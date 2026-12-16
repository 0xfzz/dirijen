/** Building a harness's argv: pure functions from a spec and the run options. */
import { join } from 'node:path';
import {
  type AdapterCtx,
  type Attachment,
  DirijenError,
  type McpServerSpec,
  type RunOptions,
} from '@dirijen/protocol/adapter';
import type { ArgSpec, AttentionSpec, LaunchSpec } from '../../spec.ts';

/**
 * `--flag value`, a bare literal, or one flag per array element.
 *
 * The value check comes FIRST: pushing a flag and then bailing out leaves a
 * dangling `--model` that the CLI eats as the *next* flag's value (one CLI reported
 * "unrecognized model (--add-dir)"). A missing optional value emits zero tokens.
 */
export function pushArg(
  argv: string[],
  spec: ArgSpec | undefined,
  value: string | string[] | undefined,
): void {
  if (!spec || spec.via === 'stdin') return;
  // A `bare` flag takes no value, so it is emitted before the value check that
  // would otherwise drop it for having nothing to pass.
  if (spec.bare) {
    if (spec.flag) argv.push(spec.flag);
    return;
  }

  const values = (value === undefined ? [] : Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === 'string' && item !== '',
  );
  if (values.length === 0) return;

  if (spec.value) {
    for (const token of spec.value.split(/\s+/).filter(Boolean)) argv.push(token);
  } else if (spec.flag) {
    if (spec.repeat) for (const item of values) argv.push(spec.flag, item);
    else argv.push(spec.flag, values[0] as string);
    return;
  }
  for (const item of values) argv.push(item);
}

export interface Launch {
  argv: string[];
  stdin?: string;
  keepStdinOpen: boolean;
}

/**
 * Our servers -> the `mcpServers` object every CLI's own config file uses.
 *
 * The `{"mcpServers":{…}}` shape is what CLIs that take an MCP config inline
 * share, so it is written once here instead of once per spec.
 */
export function mcpServerConfig(servers: readonly McpServerSpec[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const server of servers) {
    const value =
      server.transport === 'stdio'
        ? {
            type: 'stdio',
            command: server.command ?? '',
            args: server.args ?? [],
            env: Object.fromEntries((server.env ?? []).map((e) => [e.name, e.value])),
          }
        : { type: server.transport, url: server.url ?? '' };
    // defineProperty, not assignment: a server literally named `__proto__`
    // must become an own key, not invoke the prototype setter.
    Object.defineProperty(out, server.name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/**
 * Our attachments as the PATHS a CLI flag needs.
 *
 * A harness takes a path; a `file:` URL or a `data:` URL is not one. `file:` is
 * unwrapped, a plain path passes through, and a `data:` URL is REFUSED rather
 * than handed over as a filename that cannot exist — the CLI would fail with a
 * confusing "no such file" and the real cause would be lost. Inline bytes only
 * work only over a protocol that carries a real image block — a wrapper's job.
 */
export function attachmentPaths(attachments: readonly Attachment[]): string[] {
  return attachments.map((attachment) => {
    if (attachment.uri.startsWith('file:')) {
      try {
        return decodeURIComponent(new URL(attachment.uri).pathname);
      } catch {
        /* fall through to the refusal below */
      }
    } else if (!attachment.uri.includes(':') || /^[a-zA-Z]:[\\/]/.test(attachment.uri)) {
      return attachment.uri;
    }
    throw new DirijenError(
      'INVALID_STATE',
      `cannot pass '${attachment.uri.slice(0, 32)}' to a CLI that expects a file path`,
      'Use a local path or a file: URL; inline data: URLs need a wrapper whose protocol carries image blocks.',
    );
  });
}

/**
 * Write a JSON payload to a temp file and hand back its path.
 *
 * For flags that take a FILE (an output schema, say), and for
 * `--mcp-config`, whose payload carries env secrets that must not appear in
 * `ps` or process accounting. Written 0600 through `ctx.fs.write`.
 */
export async function stageJsonFile(ctx: AdapterCtx, payload: unknown, label: string): Promise<string> {
  const path = join(ctx.tmpDir(), `dirijen-${label}-${ctx.process.pid}-${ctx.randomId()}.json`);
  await ctx.fs.write(path, JSON.stringify(payload));
  return path;
}

/** What a launch is built from: the run options, without the attention binding a session does not have yet. */
export type LaunchOptions = Omit<RunOptions, 'attention' | 'prompt'> & {
  prompt?: string;
  attention?: RunOptions['attention'];
};

export function buildLaunch(
  spec: {
    launch: LaunchSpec;
    permissions?: { flag?: string; modes: Record<string, string> };
    attention?: AttentionSpec;
    /** How the prompt is framed on stdin, for a harness with a control channel. */
    promptFrame?: (prompt: string) => unknown;
    /** Present when the harness has an interactive channel we can answer on. */
    control?: unknown;
  },
  opts: LaunchOptions,
  /** Paths `stageJsonFile` already wrote, for a flag whose value is a file. */
  staged: { mcpConfig?: string; outputSchema?: string } = {},
  /**
   * `turn`: one run, the prompt goes on stdin. `session`: a long-lived process,
   * which is started before any prompt exists, so it always opens the channel
   * when the harness has one, and its stdin carries turn frames instead.
   */
  mode: 'turn' | 'session' = 'turn',
): Launch {
  const launch = spec.launch;
  const argv = [...launch.argv];

  // Can ANYONE answer this turn? Core already folds "nobody is reading" into
  // this flag, so a spec never has to ask about policy or timeouts itself. A
  // session is always opened with its channel, because its process outlives the
  // turn that would have said whether anyone is reading.
  const canAnswer = mode === 'session' || opts.attention?.interactive === true;
  // The channel exists only when we both declared one and can answer on it.
  const channel = canAnswer && spec.control !== undefined;

  // fork and resume are mutually exclusive, and core refuses both. Fork first:
  // branching is the narrower intent, so it is the one that must not be lost.
  //
  // A branch is ONE intent, but harnesses spell it two ways: a subcommand that
  // takes the id (`tool fork <id>`), or an on/off flag that only means
  // something next to a resume (`tool --resume <id> --fork`). `bare`
  // says which, so the id always reaches the flag that actually accepts a
  // value instead of being handed to the prompt.
  if (opts.fork) {
    if (launch.fork?.bare) {
      pushArg(argv, launch.resume, opts.fork);
      pushArg(argv, launch.fork, opts.fork);
    } else {
      pushArg(argv, launch.fork, opts.fork);
    }
  } else if (opts.resume) {
    pushArg(argv, launch.resume, opts.resume);
  }

  pushArg(argv, launch.model, opts.model);
  pushArg(argv, launch.addDir, opts.addDirs);
  // A mode can be expressed two ways: as a launch flag, or as a standalone flag
  // the spec declares (`--sandbox`, say). Both go through the same map, so
  // a declared flag is never dead config that makes `setMode` refuse.
  const modeFlag =
    launch.permissionMode ?? (spec.permissions?.flag ? { flag: spec.permissions.flag } : undefined);
  if (opts.permissionMode && modeFlag) {
    const mapped = spec.permissions?.modes?.[opts.permissionMode] ?? opts.permissionMode;
    pushArg(argv, modeFlag, mapped);
  }
  // Data flags are serialized here, because a CLI takes a string and we hold a
  // typed value. A spec that declares no flag for one simply gets nothing — the
  // capability is derived from the same field, so it cannot claim otherwise.
  // A payload flag takes either inline JSON or a staged file, per its spec.
  if (opts.mcpServers && opts.mcpServers.length > 0) {
    pushArg(
      argv,
      launch.mcpConfig,
      staged.mcpConfig ?? JSON.stringify({ mcpServers: mcpServerConfig(opts.mcpServers) }),
    );
  }
  if (opts.attachments && opts.attachments.length > 0) {
    pushArg(argv, launch.attach, attachmentPaths(opts.attachments));
  }
  if (opts.outputSchema !== undefined) {
    pushArg(argv, launch.outputSchema, staged.outputSchema ?? JSON.stringify(opts.outputSchema));
  }
  pushArg(argv, launch.effort, opts.effort);
  // The flags that open the interactive channel, and ONLY when the channel is
  // actually open: with nobody reading, declaring it invites a question nobody
  // will answer (ch. 9 §9.3).
  if (channel) argv.push(...(launch.interactive ?? []));
  if (launch.extra) argv.push(...launch.extra);

  let stdin: string | undefined;
  // A session has no prompt at launch: its turns are frames written later.
  if (mode === 'turn' && launch.prompt?.via === 'stdin') {
    // A control channel shares the pipe with the prompt, so the prompt goes over
    // as the harness's own frame rather than as bare text.
    if (channel && spec.promptFrame) {
      stdin = `${JSON.stringify(spec.promptFrame(opts.prompt ?? ''))}\n`;
    } else if (launch.prompt.format === 'json') {
      stdin = `${JSON.stringify({ type: 'prompt', text: opts.prompt })}\n`;
    } else {
      const text = opts.prompt ?? '';
      stdin = text.endsWith('\n') ? text : `${text}\n`;
    }
  } else if (mode === 'turn') {
    pushArg(argv, launch.prompt, opts.prompt);
  }

  // A structured harness asks on stdout and is answered on stdin, so stdin must
  // stay open or the question becomes unanswerable. With a control channel that
  // only holds while the caller can answer: otherwise nobody would ever write the
  // reply, and the harness would wait on a pipe we closed.
  const keepStdinOpen =
    mode === 'session' || (spec.attention?.structured === true && (spec.control === undefined || channel));

  return { argv, ...(stdin !== undefined ? { stdin } : {}), keepStdinOpen };
}

/** Best-effort removal of staged temporary payload files after a launch finishes or fails. */
export async function removeStagedFiles(ctx: AdapterCtx, paths: readonly string[]): Promise<void> {
  await Promise.all(
    paths.map(async (path) => {
      try {
        await ctx.fs.remove(path);
      } catch {
        /* best-effort temp cleanup */
      }
    }),
  );
}

/**
 * OpenCode — a TypeScript adapter spec.
 *
 * Verified against `opencode 1.18.35` and `opencode 2.4.3` (`opencode run --format json`).
 * Fixtures: test/fixtures/opencode-*.ndjson.
 *
 * Ground truth notes:
 *
 *   1. There is NO init/session-begins line. The session id is `sessionID` on
 *      EVERY line, so "announce the session when that field exists" matches every
 *      line and — first-match-wins — swallows all text and tools. The session is
 *      announced on `step_start` instead.
 *   2. Text lives at `part.text`, not `text`.
 *   3. A tool is reported ONCE, already finished: `type:"tool_use"` with
 *      `part.state.status = "completed"` and the output inline. In v2 the call id
 *      moved from `part.callID` to `part.id`, and title lives at `part.state.title`.
 *   4. Errors put the message at `error.message` in v2 (v1 used `error.data.message`).
 *
 * Turn end is `step_finish` with `part.reason`: `"stop"` ends the turn,
 * `"tool-calls"` means another step follows.
 */
import { join } from 'node:path';
import type { ExecAdapterSpec } from '@dirijen/exec';
import {
  discoverCommandsFromSources,
  get,
  type Line,
  num,
  obj,
  type ProbeAuthSpec,
  resolveHomeDir,
  sanitizeAuthLabel,
  str,
} from '@dirijen/harness-kit';
import { normalizeTranscriptText, sanitizeTranscriptMedia } from '@dirijen/harness-kit/normalize';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, AuthState, Command } from '@dirijen/protocol/adapter';
import { OPENCODE_AUTH, OPENCODE_USAGE_PROFILE, opencodeDescriptor } from './descriptor.ts';
import { readOpencodeHistory } from './opencode-history.ts';
import { createOpencodeIntegrationMethods, listOpencodeMcpServers } from './opencode-mcp.ts';
import { normalizeOpencodeToolOutput } from './opencode-normalize.ts';
import { listOpencodeSessions } from './opencode-sessions.ts';
import { opencodeTools } from './opencode-tools.ts';

export function parseOpencodeAuthList(result: {
  stdout: string;
  stderr: string;
  exitCode: number;
}): AuthState | null {
  const raw = result.stdout.trim();
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    let providers: string[] = [];
    let hasOauth = false;
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === 'string') providers.push(entry);
        else if (entry && typeof entry === 'object') {
          const rec = entry as Record<string, unknown>;
          const name = str(rec['provider']) ?? str(rec['id']) ?? str(rec['name']);
          if (name) providers.push(name);
          if (str(rec['type']) === 'oauth') hasOauth = true;
        }
      }
    } else if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>;
      providers = Object.keys(rec);
      hasOauth = Object.values(rec).some(
        (v) => v && typeof v === 'object' && str((v as Record<string, unknown>)['type']) === 'oauth',
      );
    }
    providers = [...new Set(providers)].filter(Boolean);
    if (providers.length === 0) {
      return { state: 'unauthenticated', reason: 'No OpenCode auth providers configured' };
    }
    const label = sanitizeAuthLabel(providers.slice(0, 3).join(', '));
    return {
      state: 'authenticated',
      mode: hasOauth ? 'oauth-personal' : 'api-key',
      ...(label ? { provider: label } : {}),
    };
  } catch {
    return null;
  }
}

/** Build auth probe checks; `--standalone` honors `XDG_DATA_HOME` overrides cleanly. */
export function opencodeProbeAuth(standalone = true): ProbeAuthSpec {
  const args = standalone
    ? ['auth', 'list', '--format', 'json', opencodeDescriptor.standaloneFlag]
    : ['auth', 'list', '--format', 'json'];
  return {
    kind: 'anyOf',
    checks: [
      {
        kind: 'command',
        args,
        // Standalone auth listing boots OpenCode's server (~6s on some setups); exceed 3s default.
        timeoutMs: standalone
          ? opencodeDescriptor.timeouts.standaloneProbeMs
          : opencodeDescriptor.timeouts.probeMs,
        parse: parseOpencodeAuthList,
      },
      {
        kind: 'env',
        names: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY'],
        mode: 'api-key',
      },
      {
        kind: 'file',
        // XDG data root is `$XDG_DATA_HOME` (default `~/.local/share`), with the
        // harness directory directly beneath it: `$XDG_DATA_HOME/opencode/auth.json`.
        path: opencodeDescriptor.authFile,
        xdg: 'data',
        nonEmptyJson: true,
        mode: 'api-key',
      },
    ],
  };
}

export const OPENCODE_PROBE_AUTH: ProbeAuthSpec = opencodeProbeAuth(true);

const part = (line: Line): unknown => get(line, 'part');
const status = (line: Line): unknown => get(part(line), 'state', 'status');

/**
 * Tokens the model was HANDED on a step: input + cache read + cache write —
 * the same sum the history reader reports for a replayed step, and the same
 * meaning `contextTokens` carries for the other wrappers. Deliberately not
 * `tokens.total`, which adds the model's own output.
 */
const stepContextTokens = (line: Line): number | undefined => {
  const input = num(get(part(line), 'tokens', 'input'));
  const read = num(get(part(line), 'tokens', 'cache', 'read'));
  const write = num(get(part(line), 'tokens', 'cache', 'write'));
  if (input === undefined && read === undefined && write === undefined) return undefined;
  return (input ?? 0) + (read ?? 0) + (write ?? 0);
};

const toolNameOf = (line: Line): string | undefined =>
  str(get(part(line), 'tool')) ?? str(get(part(line), 'name'));

const toolResultOf = (line: Line): unknown => {
  const state = obj(get(part(line), 'state'));
  if (!state) return undefined;
  const raw = state['output'] ?? state['error'];
  const output = typeof raw === 'string' ? normalizeOpencodeToolOutput(raw, toolNameOf(line)) : raw;
  const meta = obj(state['metadata']);
  const filediff = meta ? obj(meta['filediff']) : undefined;
  if (filediff) {
    return {
      ...(output !== undefined ? { output } : {}),
      metadata: { filediff: sanitizeTranscriptMedia(filediff) },
    };
  }
  return output === undefined ? undefined : sanitizeTranscriptMedia(output);
};

/** Every field of a finished tool call: name + input + output arrive together. */
const toolFields = {
  id: (l: Line) => str(get(part(l), 'id')) ?? str(get(part(l), 'callID')),
  name: toolNameOf,
  input: (l: Line) => {
    const input = get(part(l), 'state', 'input');
    return input === undefined ? undefined : sanitizeTranscriptMedia(input);
  },
  result: (l: Line) => toolResultOf(l),
  title: (l: Line) => {
    const raw = str(get(part(l), 'state', 'title')) ?? str(get(part(l), 'title'));
    return raw === undefined ? undefined : normalizeTranscriptText(raw);
  },
};

/**
 * `opencode models` prints one "<provider>/<model>" id per line, no names. Ids may
 * contain spaces ("omniroute/aihorde/AAM XL"), so the whole trimmed line is the id:
 * a stricter pattern silently dropped 113 of 2075 real models. Shared by both specs.
 */
export const opencodeModels = {
  args: ['models'],
  parse: (stdout: string) =>
    stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^[^\s/][^/]*\/\S/.test(line))
      .map((id) => ({ id })),
};

export const opencodeSpec: ExecAdapterSpec = {
  id: opencodeDescriptor.id,
  name: opencodeDescriptor.name,
  homepage: opencodeDescriptor.homepage,
  tier: 'T1',
  usageProfile: OPENCODE_USAGE_PROFILE,

  tools: opencodeTools,

  probe: {
    binary: opencodeDescriptor.binary,
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
    auth: OPENCODE_PROBE_AUTH,
  },

  // mcp is NOT claimed: OpenCode reads MCP servers from opencode.json only, and
  // `opencode run` has no flag that would let us deliver one.
  capabilities: { streaming: true, resume: true },

  launch: {
    argv: [opencodeDescriptor.binary, ...opencodeDescriptor.execArgs],
    // `opencode run [message..]` takes the prompt as a positional argument.
    prompt: {},
    resume: { flag: '--session' },
    model: { flag: '--model' },
    // `opencode run -f file` inlines the file; repeat one flag per attachment.
    attach: { flag: '-f', repeat: true },
    // `--fork` requires `--continue`/`--session`, so like claude the id goes
    // through `resume` and the switch is emitted bare.
    fork: { flag: '--fork', bare: true },
  },

  rules: [
    // 1. The session id rides on every line; announce it on the turn's first step.
    {
      event: 'session.started',
      when: (l) => l['type'] === 'step_start',
      set: { sessionId: (l) => str(l['sessionID']) },
    },

    // 2. Assistant text. NOT a delta — each `text` line is a complete block.
    {
      event: 'text.delta',
      when: (l) => l['type'] === 'text',
      set: {
        text: (l) => {
          const raw = str(get(part(l), 'text'));
          if (raw === undefined) return undefined;
          const normalized = normalizeTranscriptText(raw);
          return normalized === '' ? undefined : normalized;
        },
      },
    },

    // 3. A finished tool call. The first rule classifies success; the second is the
    //    catch-all for any other status.
    {
      event: 'tool.result',
      when: (l) => l['type'] === 'tool_use' && status(l) === 'completed',
      set: { ...toolFields, status: () => 'ok' },
    },
    {
      event: 'tool.result',
      when: (l) => l['type'] === 'tool_use',
      set: { ...toolFields, status: () => 'failed' },
    },

    // 4. A step that ends in "stop" ends the turn; "tool-calls" continues it.
    //    ORDER MATTERS: this narrow rule must precede the broad `usage` rule, or
    //    `usage` swallows the turn end. The final `step_finish` carries BOTH the
    //    turn end and that step's tokens, so the totals ride on
    //    `turn.completed.usage` rather than being dropped.
    {
      event: 'turn.completed',
      when: (l) => l['type'] === 'step_finish' && get(part(l), 'reason') === 'stop',
      set: {
        stopReason: () => 'end_turn',
        'usage.inputTokens': (l) => num(get(part(l), 'tokens', 'input')),
        'usage.outputTokens': (l) => num(get(part(l), 'tokens', 'output')),
        'usage.cachedInputTokens': (l) => num(get(part(l), 'tokens', 'cache', 'read')),
        'usage.cacheWriteTokens': (l) => num(get(part(l), 'tokens', 'cache', 'write')),
        'usage.reasoningTokens': (l) => num(get(part(l), 'tokens', 'reasoning')),
        'usage.costUsd': (l) => num(get(part(l), 'cost')),
        'usage.contextTokens': stepContextTokens,
      },
    },

    // 5. Token accounting, per step.
    //
    // opencode reports no window SIZE — only what a step moved. Context is what
    // the model was HANDED, so it is input + cache read, deliberately not
    // `tokens.total`, which adds the model's own output. There is no denominator
    // to pair it with, so the meter shows the count alone rather than inventing
    // one.
    {
      event: 'usage',
      when: (l) => l['type'] === 'step_finish',
      set: {
        inputTokens: (l) => num(get(part(l), 'tokens', 'input')),
        outputTokens: (l) => num(get(part(l), 'tokens', 'output')),
        cachedInputTokens: (l) => num(get(part(l), 'tokens', 'cache', 'read')),
        cacheWriteTokens: (l) => num(get(part(l), 'tokens', 'cache', 'write')),
        reasoningTokens: (l) => num(get(part(l), 'tokens', 'reasoning')),
        costUsd: (l) => num(get(part(l), 'cost')),
        contextTokens: stepContextTokens,
      },
    },

    // 6. Errors.
    {
      event: 'error',
      when: (l) => l['type'] === 'error',
      set: { message: (l) => str(get(l, 'error', 'message')) ?? str(get(l, 'error', 'data', 'message')) },
    },
  ],

  // `opencode run` has no approval channel and no way to fail closed on a prompt:
  // `--auto` is the only switch, and it is all-or-nothing. So we never ask.
  attention: { structured: false, onNoAnswer: 'deny' },

  // `opencode models` prints one "<provider>/<model>" id per line, no names. Ids
  // may contain spaces ("omniroute/aihorde/AAM XL"), so the whole trimmed line is
  // the id — a stricter pattern silently dropped 113 of 2075 real models.
  models: { list: opencodeModels },

  login: { argv: [opencodeDescriptor.binary, ...opencodeDescriptor.loginArgs] },

  auth: OPENCODE_AUTH,

  // Its own sessions via `opencode acp` `session/list` (`opencode db` and `opencode
  // session list` are absent or project-scoped in v2), and history via
  // `opencode session export`.
  nativeSessions: listOpencodeSessions,
  nativeHistory: readOpencodeHistory,
  mcpServers: listOpencodeMcpServers,
  ...createOpencodeIntegrationMethods(),
  listCommands: listOpencodeCommands,
};

export async function listOpencodeCommands(
  opts: { cwd?: string; env?: Record<string, string>; ctx?: AdapterCtx } = {},
): Promise<Command[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const home = resolveHomeDir(opts.env, ctx.homeDir());
  const xdgConfig =
    opts.env?.[opencodeDescriptor.configDir.envVar] ??
    join(home, opencodeDescriptor.configDir.defaultSubpath);
  const userDir = join(xdgConfig, opencodeDescriptor.appDir);
  return discoverCommandsFromSources(
    [
      ...(opts.cwd
        ? [
            { dir: join(opts.cwd, '.opencode', 'commands'), kind: 'markdown' as const },
            { dir: join(opts.cwd, '.opencode', 'command'), kind: 'markdown' as const },
            { dir: join(opts.cwd, '.opencode', 'skills'), kind: 'skills' as const },
            { dir: join(opts.cwd, '.agents', 'skills'), kind: 'skills' as const },
          ]
        : []),
      { dir: join(userDir, 'commands'), kind: 'markdown' as const },
      { dir: join(userDir, 'command'), kind: 'markdown' as const },
      { dir: join(userDir, 'skills'), kind: 'skills' as const },
      { dir: join(home, '.agents', 'skills'), kind: 'skills' as const },
    ],
    [],
    {
      fs: {
        readDir: (dir) => ctx.fs.readdir(dir, { withFileTypes: true }),
        readFile: (file) => ctx.fs.readFile(file, 'utf8'),
      },
    },
  );
}

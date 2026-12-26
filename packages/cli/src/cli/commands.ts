/**
 * The CLI commands, as a table (Command pattern).
 *
 * Each command is one function over a `CliContext`, so adding one means adding an
 * entry — not growing a switch — and each is testable with a fake context. They
 * stay thin on purpose: parse, call interface B, print. Logic that is not here
 * belongs in core (rule R2, ch. 7 §7.4).
 *
 * State-only commands (`recall`, `sessions`, `read`, `attention`)
 * go through `withReadOnlyRuntime` when the context offers it, so
 * they work while another process holds the state lock and never load wrappers.
 * Commands that drive a harness (`run`, `models`, `model`, `conformance`)
 * ask the context to load wrappers first; every other
 * context method is only ever called when a command actually needs it.
 */

import { resolve } from 'node:path';
import { truncateText } from '@dirijen/exec';
import {
  type AgentAdapter,
  type Dirijen,
  type DirijenOptions,
  errorMessage,
  type Message,
} from '@dirijen/protocol';
import { runConformance } from '../conformance/suite.ts';
import { invokeDirijenMcpServer } from '../mcp/index.ts';
import { runRecallMcpServer } from '../recall-mcp.ts';
import { runOnce } from '../run-once.ts';
import { dispatchAgentCommand } from './agent.ts';
import type { Args } from './args.ts';
import { resolveCliConfig } from './config.ts';
import { conformanceFailed, conformanceMark, summarizeConformance } from './conformance-format.ts';
import { HELP_TEXT } from './help-text.ts';
import { loadNativeHistory } from './native-history.ts';
import {
  parseAttentionKind,
  parseCount,
  parseViewRequest,
  printJson,
  requiredPositional,
  restPositionals,
} from './parsing.ts';
import type { CliPorts } from './ports.ts';
import {
  buildCommandTable,
  buildDescriptorTable,
  CLI_COMMAND_SPECS,
  type CliCommandName,
  type CommandDescriptor,
} from './registry.ts';
import { formatSearchHit, renderTranscriptCore } from './render.ts';

export type {
  CliEnv,
  CliPorts,
  CoordClientFactory,
  CoordDaemonHandle,
  CoordDaemonStartRequest,
  CoordHostPort,
  DaemonSpawnRequest,
} from './ports.ts';

export interface CliContext extends CliPorts {
  args: Args;
  /** Open a runtime for the duration of `fn`, and always close it. */
  withRuntime(fn: (dirijen: Dirijen) => Promise<void>): Promise<void>;
  /**
   * Open a read-only runtime (no state lock) for the duration of `fn`.
   * Optional so existing fake contexts keep working: state-only commands fall
   * back to `withRuntime` when it is absent.
   */
  withReadOnlyRuntime?(fn: (dirijen: Dirijen) => Promise<void>): Promise<void>;
  /** The wrappers loaded from `--adapter` / `DIRIJEN_ADAPTERS`. Core ships none. */
  wrappers?: Pick<DirijenOptions, 'adapters'>;
  /**
   * Load the wrappers named by `--adapter` / `DIRIJEN_ADAPTERS`, once. Only
   * commands that drive (or list) a harness call this; loading is the entry
   * point's job, never a side effect of opening a runtime.
   */
  loadWrappers?(): Promise<Pick<DirijenOptions, 'adapters'> | undefined>;
  /**
   * Load readable adapters once for read-only native-history recall (imported
   * or adopted harness sessions). Optional so fake contexts keep working.
   */
  loadReadOnlyAdapters?(): Promise<readonly AgentAdapter[]>;
}

export type Command = (ctx: CliContext) => Promise<void>;

export const HELP = HELP_TEXT;

/** Open the read-only runtime when offered, else the regular one (for fake contexts). */
function openReadOnly(ctx: CliContext, fn: (dirijen: Dirijen) => Promise<void>): Promise<void> {
  return ctx.withReadOnlyRuntime ? ctx.withReadOnlyRuntime(fn) : ctx.withRuntime(fn);
}

/** Load wrappers (when available), then open a regular runtime. */
async function withWrappers(ctx: CliContext, fn: (dirijen: Dirijen) => Promise<void>): Promise<void> {
  await ctx.loadWrappers?.();
  await ctx.withRuntime(fn);
}

/** Render a transcript using production `truncateText`. */
export function renderTranscript(
  messages: readonly Message[],
  opts: { compact?: boolean; markdown?: boolean } = {},
): string[] {
  return renderTranscriptCore(messages, opts, truncateText);
}

export {
  loadNativeHistory,
  NATIVE_HISTORY_MAX_PAGES,
  NATIVE_HISTORY_PAGE_SIZE,
  type NativeHistoryOptions,
} from './native-history.ts';
export { formatSearchHit, relativeAge } from './render.ts';

const adapters: Command = (ctx) =>
  withWrappers(ctx, async (dirijen) => {
    const list = await dirijen.adapters.list();
    if (list.length === 0) {
      return ctx.out('no adapters loaded — core ships none; pass --adapter <module> or set DIRIJEN_ADAPTERS');
    }
    for (const adapter of list) {
      const detail = await dirijen.adapters.get(adapter.id);
      if (ctx.args.has('json')) {
        printJson(ctx, detail);
        continue;
      }
      const probe = detail.probe;
      const status = !probe
        ? '?'
        : probe.installed
          ? `installed ${probe.version}`
          : `missing: ${probe.reason}`;
      ctx.out(
        `${adapter.id.padEnd(10)} ${adapter.tier}  ask=${adapter.attention.structured ? 'yes' : 'no'}  ${status}`,
      );
    }
  });

const run: Command = async (ctx) => {
  const adapterId = ctx.args.positional(0);
  const prompt = ctx.args.positional(1);
  if (!adapterId || !prompt) throw new Error('usage: dirijen run <adapter> "<prompt>"');
  const stateDir = resolveCliConfig({
    args: ctx.args,
    env: ctx.env,
    cwd: ctx.cwd,
    homeDir: ctx.homeDir,
  }).stateDir;
  const wrappers = (await ctx.loadWrappers?.()) ?? ctx.wrappers;
  const model = ctx.args.flag('model');
  const permissionMode = ctx.args.flag('permission');
  const policyFile = ctx.args.flag('policy');
  const result = await runOnce({
    ...wrappers,
    stateDir,
    adapterId,
    cwd: ctx.args.flag('cwd') ?? ctx.cwd,
    prompt,
    ...(model !== undefined ? { model } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(policyFile !== undefined ? { policyFile } : {}),
  });
  if (!ctx.args.has('json')) return ctx.out(result.text);
  printJson(ctx, {
    sessionId: result.sessionId,
    nativeId: result.nativeId,
    stopReason: result.stopReason,
    state: result.state,
    text: result.text,
  });
};

const models: Command = (ctx) => {
  const id = requiredPositional(ctx.args, 0, 'models <adapter>');
  return withWrappers(ctx, async (dirijen) => {
    const info = await dirijen.adapters.get(id);
    const list = await dirijen.adapters.models(id, { refresh: ctx.args.has('refresh') });
    if (ctx.args.has('json')) return printJson(ctx, list);
    if (list.length === 0) {
      const selectable = info.models.selectable ? ' (any id its CLI accepts can still be selected)' : '';
      const message = info.models.listable
        ? `${id}: could not list models right now`
        : `${id}: does not declare how to list models${selectable}`;
      return ctx.out(message);
    }
    for (const model of list) {
      ctx.out(`${model.default ? '*' : ' '} ${model.id}${model.name ? `  ${model.name}` : ''}`);
    }
  });
};

const model: Command = (ctx) => {
  const id = requiredPositional(ctx.args, 0, 'model <session> [<model>|default]');
  const next = ctx.args.positional(1);
  return withWrappers(ctx, async (dirijen) => {
    const session =
      next === undefined
        ? await dirijen.sessions.get(id)
        : await dirijen.sessions.setModel(id, next === 'default' ? null : next);
    ctx.out(`selected: ${session.model ?? '(harness default)'}`);
    if (session.activeModel) ctx.out(`last reported by the harness: ${session.activeModel}`);
  });
};

/** `recall <words…>` and its alias `sessions search <words…>`. */
function searchSessions(ctx: CliContext, queryWords: readonly string[]): Promise<void> {
  const query = queryWords.join(' ').trim();
  const grep = ctx.args.flag('grep');
  const sessionId = ctx.args.flag('session');
  if (!query && grep === undefined && sessionId === undefined) {
    throw new Error(
      'usage: dirijen recall <query> [--cwd <dir>] [--adapter <id>] [--limit <n>] [--snippets <n>] [--json]',
    );
  }
  const limit = parseCount('limit', ctx.args.flag('limit'));
  const snippets = parseCount('snippets', ctx.args.flag('snippets'));
  const cwd = ctx.args.flag('cwd');
  const adapterId = ctx.args.flag('adapter');
  const viewRequest = parseViewRequest({
    view: ctx.args.flag('view'),
    grep,
    query: query !== '' ? query : undefined,
    lines: ctx.args.flag('lines'),
    contextLines: ctx.args.flag('context-lines'),
    cursor: ctx.args.flag('cursor'),
    maxTokens: ctx.args.flag('max-tokens'),
  });
  if (sessionId !== undefined) {
    return openReadOnly(ctx, async (dirijen) => {
      const result = await dirijen.sessions.view(sessionId, viewRequest.options);
      if (ctx.args.has('json')) return printJson(ctx, result);
      if (result.markdown.trim() === '') return ctx.out('no matching lines');
      ctx.out(result.markdown);
    });
  }
  return openReadOnly(ctx, async (dirijen) => {
    const searchQuery = {
      q: query,
      ...(adapterId !== undefined ? { adapterId } : {}),
      ...(cwd !== undefined ? { cwd: resolve(ctx.cwd, cwd) } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(grep !== undefined ? { mode: 'regex' as const, pattern: grep } : {}),
    };
    const hits = await dirijen.sessions.search(searchQuery);
    if (ctx.args.has('json')) {
      if (snippets === undefined) return printJson(ctx, hits);
      return printJson(
        ctx,
        hits.map((hit) => ({ ...hit, snippets: hit.snippets.slice(0, snippets) })),
      );
    }
    if (hits.length === 0) return ctx.out('no matching sessions');
    for (const hit of hits) {
      for (const line of formatSearchHit(hit, {
        now: ctx.now(),
        ...(snippets !== undefined ? { snippets } : {}),
      })) {
        ctx.out(line);
      }
    }
  });
}

const recall: Command = (ctx) => {
  const first = ctx.args.positional(0);
  if (first === 'mcp' && ctx.args.positional(1) === undefined) {
    return openReadOnly(ctx, (dirijen) => runRecallMcpServer(dirijen, { stderr: ctx.stderr }));
  }
  if (first === 'stats' && ctx.args.positional(1) === undefined) {
    return openReadOnly(ctx, async (dirijen) => {
      const stats = await dirijen.sessions.recallStats();
      if (ctx.args.has('json')) return printJson(ctx, stats);
      ctx.out(`sessions: ${stats.sessions}`);
      ctx.out(`chunks: ${stats.chunks}`);
      if (stats.indexVersion !== undefined) ctx.out(`index version: ${stats.indexVersion}`);
      for (const [source, count] of Object.entries(stats.sources ?? {})) {
        ctx.out(`source ${source}: ${count}`);
      }
    });
  }
  if (first === 'rebuild' && ctx.args.positional(1) === undefined) {
    return ctx.withRuntime(async (dirijen) => {
      const stats = await dirijen.sessions.rebuildRecallIndex();
      if (ctx.args.has('json')) return printJson(ctx, stats);
      ctx.out(`rebuilt recall index: ${stats.sessions} sessions, ${stats.chunks} chunks`);
    });
  }
  return searchSessions(ctx, restPositionals(ctx.args, 0));
};

const sessions: Command = (ctx) => {
  if (ctx.args.positional(0) === 'search') return searchSessions(ctx, restPositionals(ctx.args, 1));
  return openReadOnly(ctx, async (dirijen) => {
    const list = await dirijen.sessions.list();
    if (ctx.args.has('json')) return printJson(ctx, list);
    if (list.length === 0) ctx.out('no sessions');
    for (const session of list) {
      const waiting = session.pendingAttention.length ? ` (${session.pendingAttention.length} waiting)` : '';
      ctx.out(
        `${session.id.padEnd(8)} ${session.state.padEnd(10)} ${session.adapterId.padEnd(10)} ${session.cwd}${waiting}`,
      );
    }
  });
};

const READ_FORMATS = ['text', 'markdown', 'json', 'digest'] as const;

const read: Command = (ctx) => {
  const id = requiredPositional(ctx.args, 0, 'read <session-id>');
  const format = ctx.args.flag('format') ?? (ctx.args.has('json') ? 'json' : 'text');
  if (!(READ_FORMATS as readonly string[]).includes(format)) {
    throw new Error(`--format must be one of: ${READ_FORMATS.join(', ')} (got '${format}')`);
  }
  const query = ctx.args.flag('query');
  const tail = parseCount('tail', ctx.args.flag('tail'));
  const maxChars = parseCount('max-chars', ctx.args.flag('max-chars'));
  const compact = ctx.args.has('compact');
  const viewRequest = parseViewRequest({
    view: ctx.args.flag('view'),
    grep: ctx.args.flag('grep'),
    query,
    lines: ctx.args.flag('lines'),
    contextLines: ctx.args.flag('context-lines'),
    cursor: ctx.args.flag('cursor'),
    maxTokens: ctx.args.flag('max-tokens'),
  });
  if (viewRequest.hasViewFlags) {
    return openReadOnly(ctx, async (dirijen) => {
      const view = await dirijen.sessions.view(id, viewRequest.options);
      if (format === 'json') return printJson(ctx, view);
      const output = maxChars !== undefined ? truncateText(view.markdown, maxChars) : view.markdown;
      if (output.trim() === '') return ctx.out('');
      ctx.out(output);
    });
  }
  return openReadOnly(ctx, async (dirijen) => {
    // A query (or an explicit digest format) reads through core's recall slice.
    if (format === 'digest' || query !== undefined) {
      const digest = await dirijen.sessions.recall(id, {
        ...(query !== undefined ? { query } : {}),
        ...(tail !== undefined ? { lastTurns: tail } : {}),
        ...(maxChars !== undefined ? { maxChars } : {}),
      });
      if (format === 'json') return printJson(ctx, digest);
      return ctx.out(maxChars !== undefined ? truncateText(digest.markdown, maxChars) : digest.markdown);
    }
    let messages = await dirijen.sessions.messages(id, tail !== undefined ? { limit: tail } : undefined);
    if (messages.length === 0 && typeof dirijen.sessions.nativeHistory === 'function') {
      messages = await loadNativeHistory(dirijen.sessions, id, {
        ...(tail !== undefined ? { tail } : {}),
        onError: (error) => {
          ctx.stderr(`dirijen: native history unavailable for '${id}': ${errorMessage(error)}\n`);
        },
      });
    }
    if (format === 'json') return printJson(ctx, messages);
    const lines = renderTranscript(messages, { compact, markdown: format === 'markdown' });
    // `--max-chars` caps the printed transcript (never JSON, which must stay valid).
    if (maxChars !== undefined) return ctx.out(truncateText(lines.join('\n'), maxChars));
    for (const line of lines) ctx.out(line);
  });
};

const attention: Command = (ctx) =>
  openReadOnly(ctx, async (dirijen) => {
    const pending = await dirijen.attention.list();
    if (pending.length === 0) ctx.out('nothing is waiting for you');
    for (const request of pending) {
      ctx.out(`\n${request.id}  [${request.kind}]  session ${request.sessionId}`);
      ctx.out(`  ${request.title}`);
      if (request.detail) ctx.out(`  ${request.detail}`);
      for (const option of request.options ?? []) ctx.out(`    ${option.id.padEnd(14)} ${option.label}`);
    }
  });

const answer: Command = (ctx) => {
  const sessionId = ctx.args.positional(0);
  const requestId = ctx.args.positional(1);
  const optionId = ctx.args.positional(2);
  if (!sessionId || !requestId || !optionId) {
    throw new Error('usage: dirijen answer <session> <request> <option>');
  }
  return ctx.withRuntime(async (dirijen) => {
    const pending = await dirijen.attention.list({ sessionId });
    const request = pending.find((r) => r.id === requestId);
    if (!request) throw new Error(`no pending request '${requestId}'`);
    const acceptance = await dirijen.attention.answer(sessionId, requestId, request.generation, {
      type: 'selected',
      optionId,
    });
    ctx.out(String(acceptance));
  });
};

const conformance: Command = (ctx) => {
  const id = requiredPositional(ctx.args, 0, 'conformance <adapter>');
  return withWrappers(ctx, async (dirijen) => {
    const results = await runConformance(dirijen, id);
    for (const result of results) {
      ctx.out(`${conformanceMark(result)} ${result.id.padEnd(5)} ${result.name}`);
      if (result.detail && (result.skipped || !result.pass)) ctx.out(`        ${result.detail}`);
    }
    const summary = summarizeConformance(results);
    ctx.out(`\n${summary.line}`);
    if (results.some((result) => conformanceFailed(result))) ctx.setExitCode(1);
  });
};

const policy: Command = (ctx) => {
  if (ctx.args.positional(0) !== 'explain') return Promise.resolve(ctx.out(HELP));
  return ctx.withRuntime(async (dirijen) => {
    const agent = ctx.args.flag('agent');
    const kind = parseAttentionKind(ctx.args.flag('kind'));
    const tool = ctx.args.flag('tool');
    const command = ctx.args.flag('command');
    const decision = await dirijen.policy.explain({
      ...(agent !== undefined ? { agent } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(tool !== undefined ? { tool } : {}),
      ...(command !== undefined ? { command } : {}),
    });
    ctx.out(`${decision.action}  (${decision.reason})`);
  });
};

const agent: Command = (ctx) => dispatchAgentCommand(ctx);

const mcp: Command = async (ctx) => {
  const exitCode = await invokeDirijenMcpServer({
    env: ctx.env,
    stderr: ctx.stderr,
    ...(ctx.loadReadOnlyAdapters !== undefined ? { loadAdapters: ctx.loadReadOnlyAdapters } : {}),
  });
  if (exitCode !== 0) {
    ctx.setExitCode(exitCode);
  }
};

const CLI_HANDLERS: Readonly<Record<CliCommandName, Command>> = {
  adapters,
  run,
  models,
  model,
  sessions,
  recall,
  read,
  attention,
  answer,
  agent,
  mcp,
  conformance,
  policy,
};

/** Full per-command descriptors: metadata from the pure registry + bound run handler. */
export const COMMAND_DESCRIPTORS: readonly CommandDescriptor<Command>[] = CLI_COMMAND_SPECS.map((spec) => ({
  ...spec,
  run: CLI_HANDLERS[spec.name],
}));

/** Descriptor lookup for dispatch and policy decisions. */
export const COMMAND_DESCRIPTOR_TABLE: Readonly<Record<string, CommandDescriptor<Command>>> =
  buildDescriptorTable(COMMAND_DESCRIPTORS);

/** Backwards-compatible handler table derived from the descriptors. */
export const COMMANDS: Readonly<Record<string, Command>> = buildCommandTable(COMMAND_DESCRIPTORS);

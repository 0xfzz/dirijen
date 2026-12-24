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

import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { truncateText } from '@dirijen/exec';
import { copyFile, mkdir, stat } from '@dirijen/platform/fs';
import type { Dirijen, DirijenOptions, Message } from '@dirijen/protocol';
import { runConformance } from '../conformance/suite.ts';
import { runRecallMcpServer } from '../recall-mcp.ts';
import { runOnce } from '../run-once.ts';
import { dispatchAgentCommand } from './agent.ts';
import type { Args } from './args.ts';
import { conformanceFailed, conformanceMark, summarizeConformance } from './conformance-format.ts';
import { HELP_TEXT } from './help-text.ts';
import type { CLI_COMMAND_NAMES } from './registry.ts';
import {
  formatSearchHit,
  parseAttentionKind,
  parseCount,
  parseLineRange,
  parseViewKind,
  renderTranscriptCore,
} from './render.ts';

export interface CliContext {
  args: Args;
  /** One line of output. */
  out(line: string): void;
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
}

export type Command = (ctx: CliContext) => Promise<void>;

export const HELP = HELP_TEXT;

const printJson = (ctx: CliContext, value: unknown): void => ctx.out(JSON.stringify(value, null, 2));

/** A required positional, or a usage error. */
function required(ctx: CliContext, index: number, usage: string): string {
  const value = ctx.args.positional(index);
  if (!value) throw new Error(`usage: dirijen ${usage}`);
  return value;
}

/** Every positional from `startIndex` on (a query may be several words). */
function restPositionals(ctx: CliContext, startIndex: number): string[] {
  const words: string[] = [];
  for (
    let index = startIndex, value = ctx.args.positional(index);
    value !== undefined;
    index += 1, value = ctx.args.positional(index)
  ) {
    words.push(value);
  }
  return words;
}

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
  const wrappers = (await ctx.loadWrappers?.()) ?? ctx.wrappers;
  const model = ctx.args.flag('model');
  const permissionMode = ctx.args.flag('permission');
  const policyFile = ctx.args.flag('policy');
  const result = await runOnce({
    ...wrappers,
    adapterId,
    cwd: ctx.args.flag('cwd') ?? process.cwd(),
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
  const id = required(ctx, 0, 'models <adapter>');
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
  const id = required(ctx, 0, 'model <session> [<model>|default]');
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
  const view = ctx.args.flag('view');
  const lines = parseLineRange(ctx.args.flag('lines'));
  const maxTokens = parseCount('max-tokens', ctx.args.flag('max-tokens'));
  if (sessionId !== undefined) {
    const kind = parseViewKind(view, grep !== undefined || query !== '' ? 'adaptive' : 'brief');
    return openReadOnly(ctx, async (dirijen) => {
      const result = await dirijen.sessions.view(sessionId, {
        view: kind,
        ...(grep !== undefined ? { grep } : {}),
        ...(query !== '' ? { query } : {}),
        ...(lines !== undefined ? { lines } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
      });
      if (ctx.args.has('json')) return printJson(ctx, result);
      if (result.markdown.trim() === '') return ctx.out('no matching lines');
      ctx.out(result.markdown);
    });
  }
  return openReadOnly(ctx, async (dirijen) => {
    const searchQuery = {
      q: query,
      ...(adapterId !== undefined ? { adapterId } : {}),
      ...(cwd !== undefined ? { cwd: resolve(cwd) } : {}),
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
      for (const line of formatSearchHit(hit, snippets !== undefined ? { snippets } : {})) ctx.out(line);
    }
  });
}

const recall: Command = (ctx) => {
  const first = ctx.args.positional(0);
  if (first === 'mcp' && ctx.args.positional(1) === undefined) {
    return openReadOnly(ctx, (dirijen) => runRecallMcpServer(dirijen));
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
  return searchSessions(ctx, restPositionals(ctx, 0));
};

const sessions: Command = (ctx) => {
  if (ctx.args.positional(0) === 'search') return searchSessions(ctx, restPositionals(ctx, 1));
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
  const id = required(ctx, 0, 'read <session-id>');
  const format = ctx.args.flag('format') ?? (ctx.args.has('json') ? 'json' : 'text');
  if (!(READ_FORMATS as readonly string[]).includes(format)) {
    throw new Error(`--format must be one of: ${READ_FORMATS.join(', ')} (got '${format}')`);
  }
  const query = ctx.args.flag('query');
  const tail = parseCount('tail', ctx.args.flag('tail'));
  const maxChars = parseCount('max-chars', ctx.args.flag('max-chars'));
  const compact = ctx.args.has('compact');
  const viewFlag = ctx.args.flag('view');
  const grep = ctx.args.flag('grep');
  const lines = parseLineRange(ctx.args.flag('lines'));
  const maxTokens = parseCount('max-tokens', ctx.args.flag('max-tokens'));
  const hasViewFlags =
    viewFlag !== undefined || grep !== undefined || lines !== undefined || maxTokens !== undefined;
  if (hasViewFlags) {
    const viewKind = parseViewKind(
      viewFlag,
      grep !== undefined || query !== undefined ? 'adaptive' : 'brief',
    );
    return openReadOnly(ctx, async (dirijen) => {
      const view = await dirijen.sessions.view(id, {
        view: viewKind,
        ...(query !== undefined ? { query } : {}),
        ...(grep !== undefined ? { grep } : {}),
        ...(lines !== undefined ? { lines } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
      });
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
      const all: Message[] = [];
      let cursor: string | undefined;
      try {
        for (let page = 0; page < 20; page += 1) {
          const result = await dirijen.sessions.nativeHistory(id, {
            ...(cursor !== undefined ? { cursor } : {}),
            limit: 200,
          });
          all.unshift(...result.messages);
          if (result.nextCursor === undefined || result.nextCursor === cursor) break;
          cursor = result.nextCursor;
        }
        messages = tail !== undefined ? all.slice(-tail) : all;
      } catch {
        // Adapter unavailable or native history unsupported: keep empty projected transcript.
      }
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
  const id = required(ctx, 0, 'conformance <adapter>');
  return withWrappers(ctx, async (dirijen) => {
    const results = await runConformance(dirijen, id);
    for (const result of results) {
      ctx.out(`${conformanceMark(result)} ${result.id.padEnd(5)} ${result.name}`);
      if (result.detail && (result.skipped || !result.pass)) ctx.out(`        ${result.detail}`);
    }
    const summary = summarizeConformance(results);
    ctx.out(`\n${summary.line}`);
    if (results.some((result) => conformanceFailed(result))) process.exitCode = 1;
  });
};

/** The built-in skills `skills install` copies, in install order. */
export const SKILL_NAMES = ['dirijen-recall', 'dirijen-agent'] as const;

/**
 * Where the canonical built-in skills live: `<repo>/.agents/skills`, resolved
 * from this file (`packages/cli/src/cli/commands.ts`). There is deliberately
 * no second copy to drift: if the checkout is missing, install says so.
 */
export function skillsSourceDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', '..', '..', '.agents', 'skills');
}

export interface InstallSkillsOptions {
  /** Directory holding the skill folders. Default: `skillsSourceDir()`. */
  sourceDir?: string;
  /** Directory to install into (its `dirijen-recall/` etc. are created). */
  targetDir?: string;
  /** Install into `~/.agents/skills/` instead of `./.agents/skills/`. */
  global?: boolean;
  /** Override home directory when `global` is true (primarily for tests). Default: `homedir()`. */
  homeDir?: string;
  /** Base for a project install. Default: the process cwd. */
  cwd?: string;
}

/**
 * Copy each built-in skill's `SKILL.md` into place, overwriting any existing
 * copy (update semantics). Returns the installed paths, in install order.
 */
export async function installSkills(opts: InstallSkillsOptions = {}): Promise<string[]> {
  const sourceRoot = opts.sourceDir ?? skillsSourceDir();
  const targetRoot =
    opts.targetDir ??
    (opts.global
      ? join(opts.homeDir ?? homedir(), '.agents', 'skills')
      : join(opts.cwd ?? process.cwd(), '.agents', 'skills'));
  const installed: string[] = [];
  for (const name of SKILL_NAMES) {
    const source = join(sourceRoot, name, 'SKILL.md');
    const found = await stat(source).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!found) {
      throw new Error(
        `built-in skill not found: ${source} — run from a Dirijen checkout (canonical skills live in .agents/skills/)`,
      );
    }
    const destination = join(targetRoot, name, 'SKILL.md');
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
    installed.push(destination);
  }
  return installed;
}

const skills: Command = async (ctx) => {
  if (ctx.args.positional(0) !== 'install') return ctx.out(HELP);
  const installed = await installSkills({ global: ctx.args.has('global') });
  if (ctx.args.has('json')) return printJson(ctx, { installed });
  for (const path of installed) ctx.out(path);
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

const COMMANDS_TABLE = {
  adapters,
  run,
  models,
  model,
  sessions,
  recall,
  read,
  skills,
  attention,
  answer,
  agent,
  conformance,
  policy,
} satisfies Record<(typeof CLI_COMMAND_NAMES)[number], Command>;

export const COMMANDS: Readonly<Record<string, Command>> = COMMANDS_TABLE;

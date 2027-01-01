/**
 * Claude Code — a TypeScript adapter spec.
 *
 * VERIFIED 2026-11-28 against `claude 2.1.332`, `claude -p --output-format
 * stream-json --verbose`, model `claude-opus-5-5`. Fixtures: test/fixtures/claude-*.ndjson.
 *
 * Verified shapes (ch. 2 §2.1):
 *   system/init      -> session_id, cwd, model, permissionMode
 *   assistant        -> message.content[0] is ONE of text | thinking | tool_use
 *   user             -> message.content[0] is a tool_result carrying the output
 *   result           -> subtype, stop_reason, usage{}, total_cost_usd
 *   rate_limit_event -> billing/quota windows ported via the `quota` side-band
 *
 * Two bugs this spec would still have if it had never met the real CLI:
 *   1. `usage` and `turn.completed` shared one predicate, and first-match-wins made
 *      `turn.completed` DEAD — the turn never ended. The narrow rule is first now
 *      (and `checkRules` rejects an unconditional rule placed before others).
 *   2. `tool.result` was never mapped, so every tool card stayed `in_progress` and
 *      the output was discarded.
 */
import { join } from 'node:path';
import type { ExecAdapterSpec } from '@dirijen/exec';
import {
  discoverCommandsFromSources,
  epochMillis,
  get,
  type Line,
  num,
  obj,
  quotaStatus,
  quotaStatusForPercent,
  resolveConfigDir,
  resolveHomeDir,
  sanitizeAuthLabel,
  str,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, AuthState, Command, QuotaWindow } from '@dirijen/protocol/adapter';
import { claudeControl, claudePromptFrame, claudeResponse } from './claude-control.ts';
import { readClaudeHistory } from './claude-history.ts';
import {
  createClaudeIntegrationMethods,
  extractClaudeMcpServers,
  listClaudeMcpServers,
} from './claude-mcp.ts';
import { listClaudeSessions } from './claude-sessions.ts';
import { claudeTaskRules } from './claude-tasks.ts';
import { claudeTools } from './claude-tools.ts';
import { claudeDescriptor } from './descriptor.ts';

/** `message.content[0]` — every capture shows exactly one block per message. */
const block = (line: Line): unknown => get(line, 'message', 'content', 0);
const blockType = (line: Line): unknown => get(block(line), 'type');

/**
 * Tokens the model was given THIS turn: input + cache creation + cache read, all
 * from the per-turn `usage` object.
 *
 * Deliberately NOT from `modelUsage`. That object is the session's running total —
 * the CLI ships `model_usage_since_last_result` beside it precisely because
 * `modelUsage` accumulates — so summing it reports the whole session as if it were
 * the current window. That is what made a two-word prompt read as 14% of a 1M
 * window: the running total had reached 136k while the turn itself re-read 18k.
 */
const promptTokensFrom = (usage: Record<string, unknown> | undefined): number | undefined => {
  if (usage === undefined) return undefined;
  const parts = [
    num(usage['input_tokens']),
    num(usage['cache_creation_input_tokens']),
    num(usage['cache_read_input_tokens']),
  ];
  // Nothing sent is "unknown", not zero: a zero would read as an empty window, and
  // the `result` of a command the CLI ran itself (`/compact`) reports all zeroes.
  const total = parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
  return total > 0 ? total : undefined;
};

/**
 * The prompt this turn ended with, from a `result` line's own `usage` object.
 *
 * `result.usage` SUMS every API request the turn made, so a turn with tool
 * calls reports both steps added together — roughly double the tokens the
 * window actually held at the end. `usage.iterations` lists each request in
 * order, so its LAST entry is the final context occupancy. The summed object
 * remains the fallback for output that does not carry iterations.
 */
const promptTokensOf = (line: Line): number | undefined => {
  const usage = obj(get(line, 'usage'));
  if (usage === undefined) return undefined;
  const iterations = usage['iterations'];
  const last = Array.isArray(iterations) ? obj(iterations[iterations.length - 1]) : undefined;
  return promptTokensFrom(last) ?? promptTokensFrom(usage);
};

/** 1M-window model ids carry the `[1m]` suffix (for example `claude-opus-4-6[1m]`). */
const ONE_MILLION_WINDOW = 1_000_000;

const windowFromModelId = (modelId: string): number | undefined =>
  modelId.includes('[1m]') ? ONE_MILLION_WINDOW : undefined;

/**
 * The window SIZE, which is a property of the model rather than of the turn. A
 * turn that fanned out lists each model it touched; the conversation's own
 * model is the one that did the most work, because choosing by key would make
 * the value depend on object order, which the CLI does not promise.
 *
 * `modelUsage` accumulates across the whole session, so after switching from a
 * 200k model to a 1M model the old model still holds the larger running total
 * and wins the "busiest" comparison — reporting the previous model's window.
 * `model_usage_since_last_result` carries only THIS turn's models, so it is the
 * per-turn source; `modelUsage` is the fallback when the CLI omits it. When a
 * record has no window of its own, a `[1m]` model id still implies one million.
 */
const contextWindowOf = (line: Line): number | undefined => {
  const perTurn = obj(get(line, 'model_usage_since_last_result'));
  const cumulative = obj(get(line, 'modelUsage'));
  const usage = perTurn !== undefined && Object.keys(perTurn).length > 0 ? perTurn : cumulative;
  if (usage === undefined) return undefined;
  let best: { tokens: number; window: number | undefined } | undefined;
  for (const [modelId, entry] of Object.entries(usage)) {
    const record = obj(entry);
    if (record === undefined) continue;
    const tokens =
      (num(record['inputTokens']) ?? 0) +
      (num(record['cacheCreationInputTokens']) ?? 0) +
      (num(record['cacheReadInputTokens']) ?? 0);
    if (best === undefined || tokens > best.tokens) {
      const reported = num(record['contextWindow']);
      best = {
        tokens,
        window: reported !== undefined && reported > 0 ? reported : windowFromModelId(modelId),
      };
    }
  }
  return best?.window;
};

/**
 * Billing/quota windows — NOT context tokens. `rate_limit_event` carries the
 * account's usage limits (a short rolling window and a weekly cap) as
 * `unifiedWindows`: each entry has a utilization fraction, a reset time
 * (epoch seconds) and a status. This is the harness's vocabulary, so the
 * translation to core's neutral `QuotaWindow` happens here and nowhere
 * else: fraction -> percent, seconds -> milliseconds, and the two known
 * durations spelled out so a client can label them without parsing labels.
 */
export const CLAUDE_WINDOW_SECONDS: Readonly<Record<string, number>> = {
  // The `limits[]` rows of the usage endpoint spell the same windows by
  // their role rather than their duration.
  session: 5 * 60 * 60,
  weekly_all: 7 * 24 * 60 * 60,
  five_hour: 5 * 60 * 60,
  seven_day: 7 * 24 * 60 * 60,
  seven_day_oauth_apps: 7 * 24 * 60 * 60,
  seven_day_opus: 7 * 24 * 60 * 60,
  seven_day_sonnet: 7 * 24 * 60 * 60,
  seven_day_cowork: 7 * 24 * 60 * 60,
};

function claudeQuotaWindows(line: Line): QuotaWindow[] | undefined {
  if (line['type'] !== 'rate_limit_event') return undefined;
  const info = obj(get(line, 'rate_limit_info'));
  if (info === undefined) return undefined;

  const windows: QuotaWindow[] = [];
  const unified = obj(info['unifiedWindows']);
  if (unified !== undefined) {
    for (const [label, raw] of Object.entries(unified)) {
      const entry = obj(raw);
      if (entry === undefined) continue;
      const utilization = num(entry['utilization']);
      const usedPercent =
        utilization === undefined ? undefined : Math.round(Math.min(100, Math.max(0, utilization * 100)));
      const resetsAt = epochMillis(entry['resetsAt']);
      const status = quotaStatus(entry['status']);
      // An entry carrying nothing is not a reading — inventing an "allowed"
      // window for it would fabricate allowance that was never reported.
      if (usedPercent === undefined && resetsAt === undefined && status === undefined) continue;
      // hasOwn: a wire label like "constructor" must not resolve through
      // Object.prototype to a non-numeric windowSeconds.
      const windowSeconds = Object.hasOwn(CLAUDE_WINDOW_SECONDS, label)
        ? CLAUDE_WINDOW_SECONDS[label]
        : undefined;
      windows.push({
        status: status ?? quotaStatusForPercent(usedPercent),
        limitType: label,
        ...(windowSeconds !== undefined ? { windowSeconds } : {}),
        ...(usedPercent !== undefined ? { usedPercent } : {}),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      });
    }
  }
  if (windows.length > 0) return windows;

  // No unified breakdown: the headline reading is still one real window.
  // The wire spells its label `rateLimitType` (see the fixtures).
  const label = str(info['rateLimitType']) ?? str(info['quotaType']);
  const resetsAt = epochMillis(info['resetsAt']);
  const status = quotaStatus(info['status']);
  if (label === undefined && resetsAt === undefined && status === undefined) return undefined;
  const windowSeconds =
    label !== undefined && Object.hasOwn(CLAUDE_WINDOW_SECONDS, label)
      ? CLAUDE_WINDOW_SECONDS[label]
      : undefined;
  return [
    {
      status: status ?? 'allowed',
      ...(label !== undefined ? { limitType: label } : {}),
      ...(windowSeconds !== undefined ? { windowSeconds } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    },
  ];
}

export function parseClaudeAuthStatus(result: {
  stdout: string;
  stderr: string;
  exitCode: number;
}): AuthState | null {
  const raw = result.stdout.trim();
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const rec = obj(parsed);
    if (!rec) return null;
    if (rec['loggedIn'] === true) {
      const authMethod = str(rec['authMethod'])?.toLowerCase();
      const apiProvider = str(rec['apiProvider']);
      const mode = authMethod?.includes('api') || authMethod === 'api_key' ? 'api-key' : 'oauth-personal';
      const account = sanitizeAuthLabel(str(rec['email']) ?? str(rec['orgName']));
      const provider = sanitizeAuthLabel(apiProvider ?? authMethod);
      return {
        state: 'authenticated',
        mode,
        ...(account ? { account } : {}),
        ...(provider ? { provider } : {}),
      };
    }
    if (rec['loggedIn'] === false) {
      return { state: 'unauthenticated', reason: 'Not logged in to Claude Code' };
    }
    return null;
  } catch {
    return null;
  }
}

export async function listClaudeCommands(
  opts: { cwd?: string; env?: Record<string, string>; ctx?: AdapterCtx } = {},
): Promise<Command[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const env = { ...ctx.env(), ...(opts.env ?? {}) };
  const configDir = resolveConfigDir({
    env,
    envVar: claudeDescriptor.configDir.envVar,
    defaultSubpath: claudeDescriptor.configDir.defaultSubpath,
    homeDir: ctx.homeDir(),
  });
  const home = resolveHomeDir(env, ctx.homeDir());
  return discoverCommandsFromSources(
    [
      ...(opts.cwd
        ? [
            {
              dir: join(opts.cwd, claudeDescriptor.configDir.defaultSubpath, 'commands'),
              kind: 'markdown' as const,
            },
            {
              dir: join(opts.cwd, claudeDescriptor.configDir.defaultSubpath, 'skills'),
              kind: 'skills' as const,
            },
            { dir: join(opts.cwd, '.agents', 'skills'), kind: 'skills' as const },
          ]
        : []),
      { dir: join(configDir, 'commands'), kind: 'markdown' as const },
      { dir: join(configDir, 'skills'), kind: 'skills' as const },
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

export const claudeSpec: ExecAdapterSpec = {
  id: claudeDescriptor.id,
  name: claudeDescriptor.name,
  homepage: claudeDescriptor.homepage,
  tier: 'T1',
  usageProfile: {
    verified: true,
    missesTokens: false,
    reportsCost: true,
    costReport: 'per-turn',
    cacheInInput: false,
    reasoningSeparate: false,
  },

  tools: claudeTools,

  probe: {
    binary: claudeDescriptor.binary,
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
    auth: {
      kind: 'anyOf',
      checks: [
        {
          kind: 'command',
          args: [...claudeDescriptor.authStatusArgs],
          parse: parseClaudeAuthStatus,
        },
        {
          kind: 'env',
          names: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
          mode: 'api-key',
        },
        {
          kind: 'file',
          path: `~/${claudeDescriptor.configDir.defaultSubpath}/${claudeDescriptor.configDir.credentialsFile}`,
          configDirEnv: claudeDescriptor.configDir.envVar,
          mode: 'oauth-personal',
        },
      ],
    },
  },

  login: { argv: [claudeDescriptor.binary, ...claudeDescriptor.loginArgs] },

  // Only the descriptive flags: mcp/fork/structuredOutput/commands are DERIVED
  // from the spec fields below, so they cannot claim more than the CLI accepts.
  capabilities: { streaming: true, resume: true, tasks: true, compact: true },

  // `--effort` takes a fixed documented set (`claude --help`): low, medium,
  // high, xhigh, max. Stated here so a client can offer the levels before a
  // session exists and validate a selection against them.
  effortLevels: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }, { id: 'max' }],

  launch: {
    argv: [claudeDescriptor.binary, ...claudeDescriptor.launchArgs],
    prompt: { via: 'stdin' },
    resume: { flag: '--resume' },
    model: { flag: '--model' },
    addDir: { flag: '--add-dir', repeat: true },
    permissionMode: { flag: '--permission-mode' },
    /**
     * `--permission-prompt-tool stdio` is what makes the CLI present itself as a
     * permission consumer, and that is what hands `AskUserQuestion` (and the plan
     * tools) back to a non-interactive session. It goes in the INTERACTIVE slot
     * because with nobody reading it would only invite a question that nobody can
     * answer — the model would ask into the void and collect a refusal. Stdin must
     * also become a stream-json channel for the answer to have somewhere to go.
     */
    interactive: ['--input-format', 'stream-json', '--permission-prompt-tool', 'stdio'],
    // `--fork-session` is an on/off flag that only means something next to
    // `--resume`. Passing the id to it (the old shape) handed the id to the
    // PROMPT, so the fork silently never happened. `bare` emits the switch and
    // lets `resume` carry the id: `--resume <id> --fork-session`.
    fork: { flag: '--fork-session', bare: true },
    // Staged to a file: the MCP config carries env secrets that must not show
    // up in `ps` or process accounting.
    mcpConfig: { flag: '--mcp-config', file: 'json' },
    // Inline JSON, which is what claude accepts here (unlike codex).
    outputSchema: { flag: '--json-schema' },
    effort: { flag: '--effort' },
  },

  /**
   * Claude Code has no command that lists models — and no validation either: an id
   * it does not know is announced as `unrecognized_model` and then attempted
   * anyway. So the catalogue is a maintained statement rather than a query, which
   * is exactly what the contract's `known` field exists for.
   *
   * Source: the CLI's own model registry and alias table (Claude Code 2.1.332),
   * cross-checked against the priced catalogue this account receives — both carry
   * the same 14 ids. Concrete ids come first, because only a concrete id says
   * which model runs: `opus` is whatever the CLI currently points at, so it cannot
   * address Opus 5 once Opus 5.5 exists. The aliases follow, since they are what
   * `--help` documents and they are how you ask for "latest of this family".
   *
   * Ordered the registry's way: the four ids it lists as `main` first (that is
   * what its own picker offers), then the previous generations it keeps
   * selectable, then the aliases. Names are the harness's own, so neighbouring ids
   * are told apart by row text rather than only by the mono id beneath it:
   * repeating the CLI's one sentence "an alias for the latest model" gave four
   * rows that read identically, which is what made a correct picker unusable.
   *
   * Pinned to a CLI version, so a model released upstream needs a row added here —
   * that is the standing maintenance this catalogue asks for. `test/models.test.ts`
   * pins the exact list and still holds the three `--help`-documented aliases
   * against the binary, so a rename fails the suite instead of quietly shrinking
   * the picker. Any unlisted id keeps working: the popover always accepts a typed
   * one, so this list is a convenience and never the permitted set.
   */
  models: {
    known: [
      // The four the CLI's registry marks `main` — current generation.
      { id: 'claude-opus-5-5', name: 'Opus 5.5' },
      { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
      { id: 'claude-haiku-5-5', name: 'Haiku 5.5' },
      { id: 'claude-fable-5-2', name: 'Fable 5.2' },
      // Previous generations, which it marks `overflow` but still accepts.
      { id: 'claude-opus-5', name: 'Opus 5' },
      { id: 'claude-sonnet-5', name: 'Sonnet 5' },
      { id: 'claude-opus-4-8', name: 'Opus 4.8' },
      { id: 'claude-opus-4-7', name: 'Opus 4.7' },
      { id: 'claude-opus-4-6', name: 'Opus 4.6' },
      { id: 'claude-opus-4-1-20250805', name: 'Opus 4.1' },
      { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
      { id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5' },
      { id: 'claude-fable-5-1', name: 'Fable 5.1' },
      { id: 'claude-fable-5', name: 'Fable 5' },
      // Aliases: the CLI resolves these itself, and they move as a family does.
      { id: 'opus', name: 'alias: latest Opus' },
      { id: 'sonnet', name: 'alias: latest Sonnet' },
      { id: 'haiku', name: 'alias: latest Haiku' },
      { id: 'fable', name: 'alias: latest Fable' },
    ],
  },

  rules: [
    // --- lifecycle ---------------------------------------------------------
    {
      event: 'session.started',
      when: (l) => l['type'] === 'system' && l['subtype'] === 'init',
      set: {
        sessionId: (l) => str(l['session_id']),
        cwd: (l) => str(l['cwd']),
        model: (l) => str(l['model']),
      },
    },

    // --- compaction --------------------------------------------------------
    // `status: compacting` opens it; a success closes with `compact_boundary`, which
    // carries both sizes, and a failure says so on the closing status line.
    {
      event: 'compaction',
      when: (l) => l['type'] === 'system' && l['subtype'] === 'status' && l['status'] === 'compacting',
      set: { status: () => 'started' },
    },
    {
      event: 'compaction',
      when: (l) => l['type'] === 'system' && l['subtype'] === 'status' && l['compact_result'] === 'failed',
      set: { status: () => 'failed' },
    },
    {
      event: 'drop',
      when: (l) => l['type'] === 'system' && l['subtype'] === 'status' && l['compact_result'] === 'success',
    },
    {
      event: 'compaction',
      when: (l) => l['type'] === 'system' && l['subtype'] === 'compact_boundary',
      set: {
        status: () => 'completed',
        tokensBefore: (l) => num(get(l, 'compact_metadata', 'pre_tokens')),
        tokensAfter: (l) => num(get(l, 'compact_metadata', 'post_tokens')),
      },
    },

    // --- assistant output --------------------------------------------------
    {
      event: 'text.delta',
      when: (l) => l['type'] === 'assistant' && blockType(l) === 'text',
      set: { text: (l) => str(get(block(l), 'text')), agentId: (l) => str(l['parent_tool_use_id']) },
    },
    // An EMPTY thinking block is emitted when thinking is on but produced
    // nothing; dropping it keeps the transcript clean instead of showing a blank card.
    {
      event: 'drop',
      when: (l) => {
        if (l['type'] !== 'assistant' || blockType(l) !== 'thinking') return false;
        const text = get(block(l), 'thinking');
        return typeof text === 'string' && text.trim() === '';
      },
    },
    {
      event: 'thinking.delta',
      when: (l) => l['type'] === 'assistant' && blockType(l) === 'thinking',
      set: {
        text: (l) => str(get(block(l), 'thinking')),
        agentId: (l) => str(l['parent_tool_use_id']),
      },
    },
    {
      event: 'tool.call',
      when: (l) => l['type'] === 'assistant' && blockType(l) === 'tool_use',
      set: {
        id: (l) => str(get(block(l), 'id')),
        name: (l) => str(get(block(l), 'name')),
        input: (l) => get(block(l), 'input'),
        agentId: (l) => str(l['parent_tool_use_id']),
      },
    },

    ...claudeTaskRules,

    // --- known noise -------------------------------------------------------
    // Hooks, thinking-token estimates and rate-limit notices are bookkeeping, not
    // conversation. Dropping what we recognise keeps `raw` meaningful.
    {
      event: 'drop',
      when: (l) =>
        l['type'] === 'system' && (l['subtype'] === 'hook_started' || l['subtype'] === 'hook_response'),
    },
    { event: 'drop', when: (l) => l['type'] === 'system' && l['subtype'] === 'thinking_tokens' },
    { event: 'drop', when: (l) => l['type'] === 'rate_limit_event' },

    // --- tool results ------------------------------------------------------
    // Claude reports the SAME call id back on a `user`/tool_result line. Mapping it
    // is what closes the tool card.
    {
      event: 'tool.result',
      when: (l) =>
        l['type'] === 'user' && blockType(l) === 'tool_result' && get(block(l), 'is_error') === true,
      set: {
        id: (l) => str(get(block(l), 'tool_use_id')),
        status: () => 'failed',
        result: (l) => get(block(l), 'content'),
        agentId: (l) => str(l['parent_tool_use_id']),
      },
    },
    {
      event: 'tool.result',
      when: (l) => l['type'] === 'user' && blockType(l) === 'tool_result',
      set: {
        id: (l) => str(get(block(l), 'tool_use_id')),
        status: () => 'ok',
        result: (l) => get(block(l), 'content'),
        agentId: (l) => str(l['parent_tool_use_id']),
      },
    },

    // --- turn end ----------------------------------------------------------
    // ORDER: the narrow success rule precedes the broad `result` error rule. The
    // final `result` carries BOTH the turn end and the totals, and one line yields
    // one event — so usage rides on `turn.completed.usage`.
    {
      event: 'turn.completed',
      when: (l) => l['type'] === 'result' && l['subtype'] === 'success',
      set: {
        stopReason: (l) => str(l['stop_reason']) ?? 'end_turn',
        'usage.inputTokens': (l) => num(get(l, 'usage', 'input_tokens')),
        'usage.outputTokens': (l) => num(get(l, 'usage', 'output_tokens')),
        'usage.cachedInputTokens': (l) => num(get(l, 'usage', 'cache_read_input_tokens')),
        'usage.cacheWriteTokens': (l) => num(get(l, 'usage', 'cache_creation_input_tokens')),
        'usage.reasoningTokens': (l) => num(get(l, 'usage', 'output_tokens_details', 'thinking_tokens')),
        'usage.costUsd': (l) => num(l['total_cost_usd']),
        // Without these the UI could show tokens but never how full the window
        // was, and the composer meter had nothing to draw.
        'usage.contextTokens': (l) => promptTokensOf(l),
        'usage.contextWindow': (l) => contextWindowOf(l),
        // With `--json-schema`, claude returns the validated object here.
        // Without this mapping the schema was enforced and its result dropped,
        // leaving only the prose in `result`.
        structured: (l) => l['structured_output'],
      },
    },
    {
      event: 'error',
      when: (l) => l['type'] === 'result',
      set: { message: (l) => str(l['result']) ?? 'claude reported a failed result', fatal: () => true },
    },
  ],

  // `system/init` advertises this harness's reusable commands as a bare list of
  // names (see test/fixtures/claude-run.ndjson). ACP carries name + description +
  // input hint; claude gives only the name, so the description stays empty rather
  // than being invented.
  commands: (line) => {
    if (line['type'] !== 'system' || line['subtype'] !== 'init') return undefined;
    const raw = line['slash_commands'];
    if (!Array.isArray(raw)) return undefined;
    return raw
      .filter((name): name is string => typeof name === 'string' && name !== '')
      .map((name) => ({ name, description: '' }));
  },
  mcp: extractClaudeMcpServers,
  mcpServers: listClaudeMcpServers,
  ...createClaudeIntegrationMethods(),
  listCommands: listClaudeCommands,

  /**
   * Live context telemetry, without stealing the line's primary event.
   *
   * The `result` line already ends the turn, so mapping `usage` there (see the
   * `turn.completed` rule) only ever updates the meter once per turn — during a
   * long multi-step turn the user watches a frozen percentage while the window
   * fills. EVERY `assistant` frame carries `message.usage` for the request that
   * produced it, which is exactly what the window held at that moment, so the
   * reading streams as it happens.
   *
   * The window SIZE is a property of the model, not of the request, and the
   * final `result` line reports it (`model_usage_since_last_result`, falling
   * back to `modelUsage`). A `[1m]` model id already implies its window, so a
   * live frame from that model can carry it before the first result lands.
   * Reporting the two separately is the point: core merges partial readings, so
   * the size learned on one line pairs with every live reading of the next.
   */
  usage: (line) => {
    if (line['type'] === 'assistant') {
      // Forwarded subagent messages carry their own usage; counting it as the
      // main conversation would make the context meter jump on child activity.
      if (str(line['parent_tool_use_id']) !== undefined) return undefined;
      const messageUsage = obj(get(line, 'message', 'usage'));
      const tokens = promptTokensFrom(messageUsage);
      if (tokens === undefined) return undefined;
      const cacheWriteTokens = num(messageUsage?.['cache_creation_input_tokens']);
      const reasoningTokens = num(get(messageUsage, 'output_tokens_details', 'thinking_tokens'));
      const modelId = str(get(line, 'message', 'model'));
      const inferredWindow = modelId === undefined ? undefined : windowFromModelId(modelId);
      return {
        contextTokens: tokens,
        ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
        ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
        ...(inferredWindow === undefined ? {} : { contextWindow: inferredWindow }),
      };
    }
    if (line['type'] === 'result') {
      const window = contextWindowOf(line);
      return window === undefined || window <= 0 ? undefined : { contextWindow: window };
    }
    return undefined;
  },

  /**
   * Usage LIMITS (billing/quota), a separate fact from the context tokens above:
   * the `rate_limit_event` line is dropped as conversation, but its windows are
   * emitted as `quota` side-band events so the meter can show how much of
   * each allowance remains.
   */
  quota: claudeQuotaWindows,

  permissions: {
    flag: '--permission-mode',
    modes: {
      ask: 'default',
      'accept-edits': 'acceptEdits',
      plan: 'plan',
      bypass: 'bypassPermissions',
    },
  },

  // `claude -p` is non-interactive with its ask tools REMOVED, until
  // `--permission-prompt-tool stdio` re-adds them and routes each ask to us as a
  // `can_use_tool` control frame we answer on stdin (see claude-control.ts).
  // A question BLOCKS the turn; with nobody reading, the CLI never asks because
  // the flag is only passed for an interactive caller.
  attention: {
    structured: true,
    kinds: ['permission', 'question', 'plan'],
    onNoAnswer: 'deny',
    policyBinding: true,
  },

  control: claudeControl,
  promptFrame: claudePromptFrame,

  /**
   * One `claude -p` process per conversation, kept across turns. Every control frame
   * is a `control_request` whose subtype the CLI names (`interrupt`, `set_model`,
   * `set_permission_mode`), and its answer is a `control_response` with our request id.
   */
  session: {
    turnFrame: claudePromptFrame,
    compactPrompt: '/compact',
    interruptFrame: (requestId) => ({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'interrupt' },
    }),
    setModelFrame: (requestId, model) => ({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_model', model },
    }),
    setModeFrame: (requestId, mode) => ({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_permission_mode', mode },
    }),
    stopTaskFrame: (requestId, taskId) => ({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'stop_task', task_id: taskId },
    }),
    response: claudeResponse,
  },
  nativeSessions: listClaudeSessions,
  nativeHistory: readClaudeHistory,

  auth: {
    allowed: ['api-key', 'oauth-personal'],
    orchestratorConsumerOAuth: 'discouraged',
    requiresUnmodifiedBinary: true,
  },
};

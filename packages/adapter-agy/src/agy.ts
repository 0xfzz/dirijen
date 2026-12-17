/**
 * Antigravity (`agy`) — a TypeScript adapter spec over ACP.
 *
 * VERIFIED 2026-11-28 against `agy 1.5.19`, `agy acp` (JSON-RPC 2.0 over stdio).
 * Fixtures: test/fixtures/acp-agy-{permission,question}.ndjson.
 *
 * The one wrapper here that can genuinely ASK mid-turn. `agy` has no exec-mode
 * approval channel (`--dangerously-skip-permissions` is all-or-nothing), so ACP's
 * `session/request_permission` is the only real channel — and it is observed, not
 * assumed: the captured fixture contains a genuine request with
 * `options: [allow/allow_once, deny/reject_once]` for a `run_command` tool.
 *
 * Three harness facts that live HERE, not in the transport:
 *
 *   1. `ask_question` is NOT a permission request. agy emits an ordinary
 *      `tool_call` named `ask_question` and then ENDS the turn, so the answer is
 *      the NEXT turn (`behaviour: 'turn-ending'`). Treating it as blocking would
 *      leave the turn waiting forever.
 *   2. Its permission fields are `args.CommandLine` / `args.Path`, not the
 *      ACP-standard shape.
 *   3. A `run_command` that outlives `WaitMsBeforeAsync` keeps running as a
 *      background task: its result text carries the task id
 *      (`<conversation>/task-<n>`), and completion is injected back as a
 *      system message naming that same id (`Task id "…" finished with
 *      result:` — or `was canceled`). Both sentences are recognised in
 *      `backgroundFromUpdate` below; a "stabilized" wake (the command is
 *      waiting for input) deliberately does NOT close the task.
 */
import { join } from 'node:path';
import type { AcpAdapterSpec, CompactTurnResult } from '@dirijen/acp';
import {
  discoverCommandsFromSources,
  formatQuestionsDetail,
  get,
  obj,
  resolveHomeDir,
  sanitizeAuthLabel,
  str,
} from '@dirijen/adapter-utils';
import type {
  AgentEvent,
  AttentionOption,
  AttentionRequestDraft,
  AuthState,
  Command,
  Question,
} from '@dirijen/protocol/adapter';

export async function listAgyCommands(
  opts: { cwd?: string; env?: Record<string, string>; appDataDir?: string } = {},
): Promise<Command[]> {
  const home = resolveHomeDir(opts.env);
  const appDataDir = opts.appDataDir ?? opts.env?.['AGY_APP_DATA_DIR'];
  const userGeminiDir = appDataDir ? join(appDataDir, '..') : join(home, '.gemini', 'antigravity');
  return discoverCommandsFromSources([
    ...(opts.cwd
      ? [
          { dir: join(opts.cwd, '.agent', 'workflows'), kind: 'markdown' as const },
          { dir: join(opts.cwd, '.agents', 'workflows'), kind: 'markdown' as const },
          { dir: join(opts.cwd, '.agent', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
          { dir: join(opts.cwd, '.agents', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
        ]
      : []),
    ...(appDataDir ? [{ dir: join(appDataDir, 'skills'), kind: 'skills' as const, prefix: 'skill:' }] : []),
    { dir: join(userGeminiDir, 'skills'), kind: 'skills' as const, prefix: 'skill:' },
    { dir: join(userGeminiDir, 'global_workflows'), kind: 'markdown' as const },
    { dir: join(home, '.agents', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
  ]);
}

import { readAgyHistory } from './agy-history.ts';
import { createAgyIntegrationMethods, listAgyMcpServers } from './agy-mcp.ts';
import { listAgyConversations } from './agy-sessions.ts';

/** An option is either a bare string or an object with a label/value field. */
function readOption(option: unknown, index: number): AttentionOption {
  if (typeof option === 'string') {
    return { id: `${index + 1}:${option}`, label: option, kind: 'other', severity: 'normal' };
  }
  const record = obj(option);
  if (!record) {
    const text = String(option);
    return { id: `${index + 1}:${text}`, label: text, kind: 'other', severity: 'normal' };
  }
  const label = String(record['label'] ?? record['name'] ?? record['value'] ?? option);
  const id = String(record['value'] ?? record['id'] ?? `${index + 1}:${label}`);
  return { id, label, kind: 'other', severity: 'normal' };
}

/**
 * `ask_question` -> a turn-ending attention draft, or `null` when this update is
 * not a question. Ported verbatim from the old declared spec: same frames, same
 * `args.questions[]` shape, same option reading.
 */
export function questionFromUpdate(update: unknown): AttentionRequestDraft | null {
  const frame = obj(update);
  if (!frame) return null;
  if (frame['sessionUpdate'] !== 'tool_call' || frame['name'] !== 'ask_question') return null;

  const rawList = get(frame, 'args', 'questions');
  const carriesMany = Array.isArray(rawList) && rawList.length > 0;
  const frames: unknown[] = carriesMany ? (rawList as unknown[]) : [frame];

  const questions: Question[] = [];
  for (const [index, element] of frames.entries()) {
    const base = carriesMany ? element : frame;

    const prompt = get(base, 'question');
    if (typeof prompt !== 'string' || prompt.trim() === '') continue;

    const rawOptions = get(base, 'options');
    const options =
      Array.isArray(rawOptions) && rawOptions.length > 0
        ? rawOptions.map((option, i) => readOption(option, i))
        : undefined;

    const multi = get(base, 'is_multi_select');
    const id = get(base, 'id');

    questions.push({
      id: typeof id === 'string' && id ? id : `q${index + 1}`,
      prompt: prompt.trim(),
      ...(options === undefined ? {} : { options }),
      multi: multi === true,
    });
  }
  if (questions.length === 0) return null;

  const detail = formatQuestionsDetail(questions);

  return {
    kind: 'question',
    // The harness asks and finishes the turn; the answer is the next turn.
    behaviour: 'turn-ending',
    title: questions[0]?.prompt ?? 'The agent asked a question',
    detail,
    questions,
    canDefer: true,
    meta: {
      ...(typeof frame['name'] === 'string' ? { tool: frame['name'] } : {}),
    },
  };
}

/** Every text a tool/message update carries, in agy's wrapped and bare shapes. */
function updateTexts(record: Record<string, unknown>): string[] {
  const texts: string[] = [];
  const push = (value: unknown): void => {
    const text = str(value);
    if (text) texts.push(text);
    const rec = obj(value);
    if (rec) {
      const own = str(rec['text']) ?? str(obj(rec['content'])?.['text']) ?? str(rec['output']);
      if (own) texts.push(own);
    }
  };
  if (Array.isArray(record['content'])) {
    for (const item of record['content']) {
      push(item);
      push(obj(item)?.['content']);
    }
  } else {
    push(record['content']);
  }
  push(record['rawOutput']);
  return texts;
}

/**
 * An `agy` background task id (`<conversation>/task-<n>`).
 *
 * Pinning the shape keeps regex literals or quoted prose from being parsed as
 * task ids when a tool reads or diffs this file.
 */
const AGY_TASK_ID_PATTERN = '[A-Za-z0-9._-]+\\/task-\\d+';
const AGY_TASK_STARTED_RE = new RegExp(
  `^Tool is running as a background task with task id:\\s*(${AGY_TASK_ID_PATTERN})\\s*$`,
  'm',
);
const AGY_TASK_DESC_RE = /^Task Description:\s*([^\n]+)/m;
const AGY_TASK_FINISHED_RE = new RegExp(
  `Task id "(${AGY_TASK_ID_PATTERN})" (finished with result|was canceled|was cancelled)`,
);
const AGY_TASK_SENDER_RE = new RegExp(`sender=\\s*(${AGY_TASK_ID_PATTERN})\\b`);

/**
 * agy's background task lifecycle, from its own result and wake texts.
 *
 * Start (in the `run_command` result): standalone line "Tool is running as a
 * background task with task id: <conversation>/task-<n>" plus an optional
 * "Task Description:" line, with no exited-command header.
 * Finish (in a later injected system message): `Task id "<id>" finished with
 * result:` followed by "The command completed successfully." or "The command
 * failed …", or `Task id "<id>" was canceled …`. The sender= form of the
 * same message is recognised too. A "stabilized / waiting for input" wake
 * matches neither and stays open.
 */
export function backgroundFromUpdate(update: unknown): AgentEvent[] | null {
  const record = obj(update);
  if (!record) return null;
  // Kind-guarded, like every other marker: the start text only counts in a
  // completed `run_command` / `execute` tool result that did not already exit,
  // and the finish text only in a message chunk. Without these guards, reading
  // or diffing files containing the marker text or regexes (including this
  // file itself) opens a phantom background task that holds the turn open.
  const kind = String(record['sessionUpdate'] ?? '');
  const joined = updateTexts(record).join('\n');

  if (kind === 'tool_call_update') {
    if (record['status'] !== undefined && record['status'] !== 'completed') return null;
    if (record['kind'] !== undefined && record['kind'] !== 'execute') return null;
    if (record['name'] !== undefined && record['name'] !== 'run_command') return null;
    const rawOut = obj(record['rawOutput']);
    if (rawOut && (typeof rawOut['exit_code'] === 'number' || typeof rawOut['exitCode'] === 'number')) {
      return null;
    }
    if (/^Command exited with code\b/m.test(joined)) return null;
    const started = AGY_TASK_STARTED_RE.exec(joined);
    if (!started) return null;
    const taskId = started[1] ?? '';
    const title = AGY_TASK_DESC_RE.exec(joined)?.[1]?.trim();
    return [{ type: 'task.started', taskId, kind: 'shell', ...(title ? { title } : {}) }];
  }

  if (kind !== 'agent_message_chunk' && kind !== 'user_message_chunk') return null;
  const finished =
    AGY_TASK_FINISHED_RE.exec(joined) ??
    (() => {
      const sender = AGY_TASK_SENDER_RE.exec(joined);
      return sender && /finished with result/.test(joined)
        ? [sender[0], sender[1], 'finished with result']
        : null;
    })();
  if (!finished) return null;
  const taskId = finished[1] ?? '';
  const verb = finished[2] ?? '';
  const status = verb.startsWith('was') ? 'cancelled' : /command failed/i.test(joined) ? 'failed' : 'ok';
  return [{ type: 'task.finished', taskId, status }];
}

/**
 * agy runs `/compact` as a prompt without emitting ACP `compaction_update`, and
 * its mid-turn `usage_update` counts the summarization call (`input + output`)
 * rather than the compacted window. Synthesize the outcome and reset `contextTokens`
 * to the generated summary's output token count until the next turn measures again.
 */
export function agyCompactFromTurn(result: CompactTurnResult): AgentEvent[] {
  if (result.hadError || result.stopReason !== 'end_turn') {
    return [{ type: 'compaction', status: 'failed' }];
  }

  const contextWindow = result.usageUpdate?.contextWindow ?? result.turnUsage?.contextWindow;
  const tokensBefore = result.turnUsage?.inputTokens ?? result.usageUpdate?.contextTokens;
  const tokensAfter = result.turnUsage?.outputTokens;

  if (tokensAfter === undefined && result.text.trim() !== '') {
    return [
      { type: 'compaction', status: 'failed' },
      { type: 'error', message: result.text.trim() },
    ];
  }

  const events: AgentEvent[] = [
    {
      type: 'compaction',
      status: 'completed',
      ...(tokensBefore !== undefined ? { tokensBefore } : {}),
      ...(tokensAfter !== undefined ? { tokensAfter } : {}),
    },
  ];

  if (tokensAfter !== undefined) {
    events.push({
      type: 'usage',
      contextTokens: tokensAfter,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
    });
  } else if (contextWindow !== undefined) {
    events.push({ type: 'usage', contextWindow });
  }

  return events;
}

export function parseAgyLoginStatus(result: {
  stdout: string;
  stderr: string;
  exitCode: number;
}): AuthState | null {
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  if (result.exitCode === 0) {
    const match = /Signed in as\s+([^\s(]+)(?:\s*\(([^)]+)\))?/i.exec(combined);
    const account = sanitizeAuthLabel(match?.[1]);
    const provider = sanitizeAuthLabel(match?.[2]);
    return {
      state: 'authenticated',
      mode: 'oauth-personal',
      ...(account ? { account } : {}),
      ...(provider ? { provider } : {}),
    };
  }
  if (result.exitCode === 1 || /not signed in|not logged in|unauthenticated/i.test(combined)) {
    return {
      state: 'unauthenticated',
      reason: sanitizeAuthLabel(combined, 160) ?? 'Not signed in to Antigravity',
    };
  }
  return null;
}

export const agySpec: AcpAdapterSpec = {
  id: 'agy',
  name: 'Antigravity',
  homepage: 'https://antigravity.google',
  // T0: it speaks ACP natively, so the transport does the framing.
  tier: 'T0',

  probe: {
    binary: 'agy',
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
    auth: {
      kind: 'anyOf',
      checks: [
        {
          kind: 'command',
          args: ['login', '--status'],
          parse: parseAgyLoginStatus,
        },
        { kind: 'env', names: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], mode: 'api-key' },
      ],
    },
  },

  login: { argv: ['agy', 'login'] },

  // `effort`/`config`: agy advertises config options at session setup —
  // including `thought_level` (low/medium/high/xhigh) — and accepts
  // `session/set_config_option` for them (verified live, `agy 1.5.19`).
  capabilities: { streaming: true, resume: true, mcp: true, login: true, effort: true, config: true },

  compact: {
    prompt: '/compact',
    holdPromptUsage: true,
    fromTurn: agyCompactFromTurn,
  },

  // agy's backgrounded `run_command`: still running under a task id in its
  // result text, finished by an injected system message naming the same id.
  markers: [backgroundFromUpdate],

  argv: ['agy', 'acp', '--process-per-session'],

  attention: {
    structured: true,
    kinds: ['permission', 'question'],
    persistence: 'none',
    policyBinding: false,
    // Not required when structured, but declared so a non-interactive caller has a
    // defined answer instead of a hang.
    onNoAnswer: 'deny',

    // agy's own vocabulary for a permission prompt's human-facing fields.
    permission: {
      detail: (toolCall) => str(get(toolCall, 'args', 'CommandLine')),
      command: (toolCall) => str(get(toolCall, 'args', 'CommandLine')),
      path: (toolCall) => str(get(toolCall, 'args', 'Path')),
    },

    question: questionFromUpdate,
  },

  // ACP's own mode method (not vendor vocabulary), so a caller can switch the
  // agent's operating mode between turns. Re-sent every turn like the model,
  // because a fresh process starts on the harness's default mode.
  modes: {
    set: {
      method: 'session/set_mode',
      params: ({ session, mode }) => ({ sessionId: session, modeId: mode }),
    },
  },

  // agy's OWN mode ids. Our canonical ids are TRANSLATED through this map before
  // `session/set_mode`, so `ask` becomes agy's `default` instead of being sent
  // raw and rejected. `agy`'s own `auto` mode still asks before irreversible
  // actions, so `bypass` additionally launches `agy acp` with
  // `--dangerously-skip-permissions` (and toggles trigger a reopen with resume).
  permissions: {
    modes: {
      ask: 'default',
      'accept-edits': 'accept-edits',
      plan: 'plan',
      bypass: 'auto',
    },
  },
  modeLaunchArgs: {
    bypass: {
      args: ['--dangerously-skip-permissions'],
      name: 'Bypass',
      detail: 'Auto-approve all tool permission requests (--dangerously-skip-permissions).',
    },
  },

  models: {
    // `agy models` prints a "Fetching..." banner, then "<id>\t<name>" lines.
    list: {
      args: ['models'],
      parse: (stdout) =>
        stdout
          .split(/\r?\n/)
          .map((line) => /^(\S+)\t+(.+)$/.exec(line))
          .filter((match): match is RegExpExecArray => match !== null)
          .map((match) => ({ id: (match[1] as string).trim(), name: (match[2] as string).trim() })),
    },
    // session/new|load -> models.availableModels[{modelId,name}], currentModelId.
    session: {
      list: (result) => {
        const value = get(result, 'models', 'availableModels');
        return Array.isArray(value) ? value : undefined;
      },
      id: (element) => str(get(element, 'modelId')),
      name: (element) => str(get(element, 'name')),
      current: (result) => str(get(result, 'models', 'currentModelId')),
    },
    // `session/set_model` -> {} on success, -32602 "Unknown model ID" otherwise.
    // Re-sent every turn: a switch does NOT survive a new process.
    set: {
      method: 'session/set_model',
      params: ({ session, model }) => ({ sessionId: session, modelId: model }),
    },
  },

  auth: {
    allowed: ['oauth-personal', 'api-key'],
    // agy refuses personal OAuth for machine-generated prompts. Declared here so
    // the footer is truthful; core does not enforce it (the caller owns that).
    orchestratorConsumerOAuth: 'prohibited',
    requiresUnmodifiedBinary: true,
  },

  // Its own saved conversations, from `agy conversations list`. The table carries no
  // directory column, so entries have no cwd — see agy-sessions.ts for why a scope
  // cannot be applied rather than returning nothing.
  nativeSessions: listAgyConversations,
  nativeHistory: readAgyHistory,
  mcpServers: (mcpOpts) => listAgyMcpServers({ ...(mcpOpts.env === undefined ? {} : { env: mcpOpts.env }) }),
  ...createAgyIntegrationMethods(),
  listCommands: (cmdOpts) =>
    listAgyCommands({
      ...(cmdOpts.cwd === undefined ? {} : { cwd: cmdOpts.cwd }),
      ...(cmdOpts.env === undefined ? {} : { env: cmdOpts.env }),
    }),
};

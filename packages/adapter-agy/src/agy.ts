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
 * Two harness facts that live HERE, not in the transport:
 *
 *   1. `ask_question` is NOT a permission request. agy emits an ordinary
 *      `tool_call` named `ask_question` and then ENDS the turn, so the answer is
 *      the NEXT turn (`behaviour: 'turn-ending'`). Treating it as blocking would
 *      leave the turn waiting forever.
 *   2. Its permission fields are `args.CommandLine` / `args.Path`, not the
 *      ACP-standard shape.
 */
import { join } from 'node:path';
import type { AcpAdapterSpec, CompactTurnResult } from '@dirijen/acp';
import type {
  AgentEvent,
  AttentionOption,
  AttentionRequestDraft,
  AuthState,
  Command,
  Question,
} from '@dirijen/core/adapter';
import {
  discoverCommandsFromSources,
  formatQuestionsDetail,
  get,
  obj,
  resolveHomeDir,
  sanitizeAuthLabel,
  str,
} from '@dirijen/exec';

export async function listAgyCommands(
  opts: { cwd?: string; env?: Record<string, string>; appDataDir?: string } = {},
): Promise<Command[]> {
  const home = resolveHomeDir(opts.env);
  const appDataDir = opts.appDataDir ?? opts.env?.AGY_APP_DATA_DIR;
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
import { listAgyMcpServers } from './agy-mcp.ts';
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
  const label = String(record.label ?? record.name ?? record.value ?? option);
  const id = String(record.value ?? record.id ?? `${index + 1}:${label}`);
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
  if (frame.sessionUpdate !== 'tool_call' || frame.name !== 'ask_question') return null;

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
      options,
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
    meta: { tool: typeof frame.name === 'string' ? frame.name : undefined },
  };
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

  capabilities: { streaming: true, resume: true, mcp: true, login: true },

  compact: {
    prompt: '/compact',
    holdPromptUsage: true,
    fromTurn: agyCompactFromTurn,
  },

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
  // raw and rejected. No launch flag: ACP delivers the change over the protocol.
  permissions: {
    modes: {
      ask: 'default',
      'accept-edits': 'accept-edits',
      plan: 'plan',
      bypass: 'auto',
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
  mcpServers: (mcpOpts) => listAgyMcpServers({ env: mcpOpts.env }),
  listCommands: (cmdOpts) => listAgyCommands({ cwd: cmdOpts.cwd, env: cmdOpts.env }),
};

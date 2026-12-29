/**
 * Pure agy protocol/control mappings.
 *
 * Kept free of runtime `@dirijen/harness-kit`/`@dirijen/acp` imports so the rules
 * can be exercised directly by `formal/protocol.tla.ts`; `agy.ts` re-exports and
 * delegates here (behavior unchanged). The tiny field helpers mirror
 * `@dirijen/harness-kit`'s `str`/`obj`/`get`/`sanitizeAuthLabel` until the kit
 * exposes a dependency-free subpath.
 */
import type { CompactTurnResult } from '@dirijen/acp';
import type {
  AgentEvent,
  AttentionOption,
  AttentionRequestDraft,
  AuthState,
  Question,
} from '@dirijen/protocol/adapter';
import { isRecord } from '@dirijen/protocol/adapter';

const obj = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);

function get(root: unknown, ...path: Array<string | number>): unknown {
  let cursor: unknown = root;
  for (const key of path) {
    if (cursor === null || cursor === undefined) return undefined;
    if (typeof key === 'number') {
      if (!Array.isArray(cursor)) return undefined;
      cursor = cursor[key];
    } else {
      if (typeof cursor !== 'object' || Array.isArray(cursor)) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
  }
  return cursor;
}

function sanitizeAuthLabel(raw: string | undefined, maxLen = 80): string | undefined {
  if (!raw) return undefined;
  // Fresh literals per call (also keeps TLA-ts from tracking module regex state).
  const ansi = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[a-zA-Z]`, 'g');
  const stripped = raw.replace(ansi, '').replace(/\s+/g, ' ').trim();
  if (!stripped) return undefined;
  if (/^(?:sk-|rk-|pk-|ak-|AIza|ghp_|gho_|github_pat_|xox[baprs]-|ya29\.|Bearer\s+)/i.test(stripped)) {
    return undefined;
  }
  if (stripped.length >= 40 && !/[\s@.]/.test(stripped)) return undefined;
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 3)}...` : stripped;
}

function formatQuestionsDetail(questions: readonly Question[]): string {
  return questions
    .map((question) => {
      const opts = question.options?.map((option) => `  - ${option.label}`).join('\n');
      return opts ? `${question.prompt}\n${opts}` : question.prompt;
    })
    .join('\n');
}

/** Convert primitive wire values only; records, arrays, and functions are never stringified. */
function optionPrimitiveText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return undefined;
}

/** Preserve documented object options without coercing arbitrary object fields. */
function readOption(option: unknown, index: number): AttentionOption | undefined {
  const primitive = optionPrimitiveText(option);
  if (primitive !== undefined) {
    return { id: `${index + 1}:${primitive}`, label: primitive, kind: 'other', severity: 'normal' };
  }
  const record = obj(option);
  if (!record) return undefined;
  const label =
    optionPrimitiveText(record['label']) ??
    optionPrimitiveText(record['name']) ??
    optionPrimitiveText(record['value']) ??
    `Option ${index + 1}`;
  const selectedId = optionPrimitiveText(record['value']) ?? optionPrimitiveText(record['id']);
  const id = selectedId !== undefined && selectedId.trim() !== '' ? selectedId : `${index + 1}:${label}`;
  return { id, label, kind: 'other', severity: 'normal' };
}

/**
 * `ask_question` -> a turn-ending attention draft, or `null` when this update is
 * not a question. It preserves the declared frame and `args.questions[]` shape;
 * bare options and object-option fields accept primitives without coercing
 * whole objects or non-primitive values.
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
    const options: AttentionOption[] = [];
    if (Array.isArray(rawOptions)) {
      for (const [optionIndex, option] of rawOptions.entries()) {
        const parsed = readOption(option, optionIndex);
        if (parsed !== undefined) options.push(parsed);
      }
    }

    const multi = get(base, 'is_multi_select');
    const id = get(base, 'id');

    questions.push({
      id: typeof id === 'string' && id ? id : `q${index + 1}`,
      prompt: prompt.trim(),
      ...(options.length > 0 ? { options } : {}),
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

/** ACP's canonical compact-turn result shape (re-exported for existing callers). */
export type CompactTurnResultLike = CompactTurnResult;

/**
 * agy runs `/compact` as a prompt without emitting ACP `compaction_update`, and
 * its mid-turn `usage_update` counts the summarization call (`input + output`)
 * rather than the compacted window. Synthesize the outcome and reset `contextTokens`
 * to the generated summary's output token count until the next turn measures again.
 */
export function agyCompactFromTurn(result: CompactTurnResultLike): AgentEvent[] {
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

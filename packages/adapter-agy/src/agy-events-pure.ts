/**
 * Pure agy protocol/control mappings.
 *
 * Kept free of `@dirijen/harness-kit`/`@dirijen/acp` imports so the rules can be
 * exercised directly by `formal/protocol.tla.ts`; `agy.ts` re-exports and delegates
 * here (behavior unchanged). The tiny field helpers mirror `@dirijen/harness-kit`'s
 * `str`/`obj`/`get`/`sanitizeAuthLabel` exactly, as `app-server-collab.ts` does.
 */
import type {
  AgentEvent,
  AttentionOption,
  AttentionRequestDraft,
  AuthState,
  Question,
} from '@dirijen/protocol/adapter';

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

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
  const startedRe = new RegExp(
    `^Tool is running as a background task with task id:\\s*(${AGY_TASK_ID_PATTERN})\\s*$`,
    'm',
  );
  const descRe = /^Task Description:\s*([^\n]+)/m;
  const finishedRe = new RegExp(
    `Task id "(${AGY_TASK_ID_PATTERN})" (finished with result|was canceled|was cancelled)`,
  );
  const senderRe = new RegExp(`sender=\\s*(${AGY_TASK_ID_PATTERN})\\b`);

  if (kind === 'tool_call_update') {
    if (record['status'] !== undefined && record['status'] !== 'completed') return null;
    if (record['kind'] !== undefined && record['kind'] !== 'execute') return null;
    if (record['name'] !== undefined && record['name'] !== 'run_command') return null;
    const rawOut = obj(record['rawOutput']);
    if (rawOut && (typeof rawOut['exit_code'] === 'number' || typeof rawOut['exitCode'] === 'number')) {
      return null;
    }
    if (/^Command exited with code\b/m.test(joined)) return null;
    const started = startedRe.exec(joined);
    if (!started) return null;
    const taskId = started[1] ?? '';
    const title = descRe.exec(joined)?.[1]?.trim();
    return [{ type: 'task.started', taskId, kind: 'shell', ...(title ? { title } : {}) }];
  }

  if (kind !== 'agent_message_chunk' && kind !== 'user_message_chunk') return null;
  const finished =
    finishedRe.exec(joined) ??
    (() => {
      const sender = senderRe.exec(joined);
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

/** Minimal structural shape of the ACP compact turn result this mapper reads. */
export interface CompactTurnResultLike {
  stopReason: string;
  usageUpdate?: {
    contextTokens?: number;
    contextWindow?: number;
  };
  turnUsage?: {
    inputTokens?: number;
    outputTokens?: number;
    contextWindow?: number;
  };
  hadError: boolean;
  text: string;
}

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

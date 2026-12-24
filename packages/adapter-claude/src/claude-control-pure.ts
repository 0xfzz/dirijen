/**
 * Pure Claude `can_use_tool` control mapping.
 *
 * Kept free of `@dirijen/exec` imports so the rules can be exercised directly by
 * `formal/control.tla.ts`; `claude-control.ts` re-exports and delegates here
 * (behavior unchanged).
 */
import type {
  AttentionOption,
  AttentionOutcome,
  AttentionRequestDraft,
  Question,
} from '@dirijen/protocol/adapter';

type Line = Record<string, unknown>;

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function formatQuestionsDetail(questions: readonly Question[]): string {
  return questions
    .map((question) => {
      const opts = question.options?.map((option) => `  - ${option.label}`).join('\n');
      return opts ? `${question.prompt}\n${opts}` : question.prompt;
    })
    .join('\n');
}

/** `<question><option>`, 1-based — stable, and it is what a UI sends back. */
const optionKey = (question: number, option: number): string => `q${question + 1}o${option + 1}`;

/** The questions a `can_use_tool` input carries, or `[]` when it carries none. */
function questionsFrom(input: Record<string, unknown>): { questions: Question[]; raw: unknown[] } {
  const raw = Array.isArray(input['questions']) ? input['questions'] : [];
  const questions: Question[] = [];
  for (const [index, element] of raw.entries()) {
    const frame = obj(element);
    const prompt = str(frame?.['question']);
    if (!frame || !prompt) continue;

    const options: AttentionOption[] = [];
    // An empty option list means a FREE-TEXT question, which is why the length
    // check is here and not a truthiness check on `options`.
    const rawOptions = Array.isArray(frame['options']) ? frame['options'] : [];
    for (const [position, rawOption] of rawOptions.entries()) {
      const option = obj(rawOption);
      const label = str(option?.['label']);
      if (!option || !label) continue;
      const detail = str(option['description']);
      options.push({
        id: optionKey(index, position),
        label,
        kind: 'other',
        severity: 'normal',
        ...(detail === undefined ? {} : { detail }),
      });
    }

    const header = str(frame['header']);
    questions.push({
      id: `q${index + 1}`,
      prompt,
      multi: frame['multiSelect'] === true,
      ...(header === undefined ? {} : { header }),
      ...(options.length === 0
        ? {}
        : {
            // `Question.options` is the narrower shape: id/label/detail, with no
            // option KIND — a question is a choice, not a permission decision.
            options: options.map((option) => ({
              id: option.id,
              label: option.label,
              ...(option.detail === undefined ? {} : { detail: option.detail }),
            })),
          }),
    });
  }
  return { questions, raw };
}

/** A `can_use_tool` frame -> a question draft, or `null` when it carries none. */
function questionDraft(
  input: Record<string, unknown>,
  requestId: string,
  tool: string,
): AttentionRequestDraft | null {
  const { questions, raw } = questionsFrom(input);
  if (questions.length === 0) return null;
  const detail = formatQuestionsDetail(questions);
  return {
    kind: 'question',
    // The ask blocks the turn and the answer resumes it in place (fact 2 above).
    behaviour: 'blocking',
    title: questions[0]?.prompt ?? 'The agent asked a question',
    detail,
    questions,
    canDefer: false,
    meta: { tool },
    native: { requestId, questions: raw },
  };
}

/**
 * A tool approval. With `--permission-prompt-tool stdio` the CLI routes anything
 * its own permission mode did not already decide, so a real approval can reach us
 * — which is exactly what `claude -p` could not do before.
 */
function approvalDraft(request: Record<string, unknown>, requestId: string): AttentionRequestDraft {
  const tool = str(request['tool_name']) ?? 'tool';
  const input = obj(request['input']) ?? {};
  const command = str(input['command']);
  const path = str(input['file_path']) ?? str(input['path']) ?? str(input['notebook_path']);
  const detail = command ?? path;

  return {
    kind: tool === 'EnterPlanMode' || tool === 'ExitPlanMode' ? 'plan' : 'permission',
    behaviour: 'blocking',
    title: tool === 'ExitPlanMode' ? 'Approve the plan?' : `Allow ${tool}?`,
    ...(detail === undefined ? {} : { detail }),
    options: [
      { id: 'allow', label: 'Allow', kind: 'allow_once', severity: 'normal' },
      { id: 'deny', label: 'Deny', kind: 'reject_once', severity: 'dangerous' },
    ],
    canDefer: false,
    meta: { tool, ...(command === undefined ? {} : { command }), ...(path === undefined ? {} : { path }) },
    native: { requestId, input },
  };
}

/**
 * Our outcome -> the question answers, keyed by the QUESTION TEXT.
 *
 * Two consumer shapes arrive here and both must work: an `answers` record (a form
 * with several questions), and a single `selected` option id (what the reference
 * web UI sends when a question is rendered as buttons).
 */
function answersFrom(
  draft: AttentionRequestDraft,
  outcome: AttentionOutcome,
): Record<string, string | string[]> | null {
  const questions = draft.questions ?? [];
  if (outcome.type === 'answers') {
    const answers: Record<string, string | string[]> = {};
    for (const question of questions) {
      // Read only OWN keys from the caller record: a question prompt like
      // "constructor" must not resolve through Object.prototype to a function.
      const own = (key: string): string | string[] | undefined =>
        Object.hasOwn(outcome.values, key) ? outcome.values[key] : undefined;
      const value = own(question.id) ?? own(question.prompt);
      if (value !== undefined) {
        // defineProperty keeps a prompt literally named "__proto__" as an own
        // enumerable answer key instead of mutating the object's prototype.
        Object.defineProperty(answers, question.prompt, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    return Object.keys(answers).length > 0 ? answers : null;
  }
  if (outcome.type === 'selected') {
    for (const question of questions) {
      const chosen = question.options?.find((option) => option.id === outcome.optionId);
      if (chosen) return { [question.prompt]: chosen.label };
    }
    return null;
  }
  return null;
}

/** The `control_response` envelope every answer rides in. */
const replyEnvelope = (requestId: string | undefined, response: unknown): unknown => ({
  type: 'control_response',
  response: { subtype: 'success', request_id: requestId, response },
});

/**
 * Draft + outcome -> the exact frame the CLI expects on stdin.
 *
 * A question is answered only by ANSWERS: there is nothing else "allow" can mean,
 * so a refusal shape (cancel, timeout, defer) is reported to the model as a denial
 * rather than as an empty answer set it would read as a real reply.
 */
export function claudeReply(draft: AttentionRequestDraft, outcome: AttentionOutcome): unknown {
  const requestId = str(obj(draft.native)?.['requestId']);
  const questions = draft.questions ?? [];

  if (questions.length > 0) {
    const answers = answersFrom(draft, outcome);
    if (!answers) {
      return replyEnvelope(requestId, {
        behavior: 'deny',
        message: 'The user did not answer the question. Continue without it.',
      });
    }
    // `questions` must be echoed back: the CLI validates the answer against them.
    const raw = obj(draft.native)?.['questions'] ?? [];
    return replyEnvelope(requestId, { behavior: 'allow', updatedInput: { questions: raw, answers } });
  }

  const allowed =
    outcome.type === 'approved' ||
    outcome.type === 'submitted' ||
    (outcome.type === 'selected' && outcome.optionId !== 'deny');
  if (allowed) {
    // An approval may carry the input the user edited (updatedInput); otherwise the original stands.
    const original = obj(obj(draft.native)?.['input']) ?? {};
    const edited = outcome.type === 'approved' ? obj(outcome.input) : undefined;
    return replyEnvelope(requestId, { behavior: 'allow', updatedInput: edited ?? original });
  }
  return replyEnvelope(requestId, {
    behavior: 'deny',
    message: 'The user declined this request.',
  });
}

/**
 * The prompt as a `user` frame (fact 1): a control channel only listens on a
 * stream-json stdin, and that is also the only place the answer can be written.
 */
export const claudePromptFrame = (prompt: string): unknown => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'text', text: prompt }] },
});

/**
 * Is `line` the CLI's answer to our control request `requestId`? `true` for success,
 * `false` for an error answer, `null` when it is some other line.
 */
export function claudeResponse(line: Line, requestId: string): boolean | null {
  if (line['type'] !== 'control_response') return null;
  const body = obj(line['response']);
  if (body?.['request_id'] !== requestId) return null;
  return body['subtype'] === 'success';
}

/** A `control_request` frame -> a draft, or `null` when it is not a modeled ask. */
export function claudeAsk(frame: Line): AttentionRequestDraft | null {
  if (frame['type'] !== 'control_request') return null;
  const request = obj(frame['request']);
  if (request?.['subtype'] !== 'can_use_tool') return null;
  const requestId = str(frame['request_id']) ?? '';
  const input = obj(request['input']) ?? {};
  const tool = str(request['tool_name']) ?? '';
  if (tool === 'AskUserQuestion') return questionDraft(input, requestId, tool);
  return approvalDraft(request, requestId);
}

export function claudeAck(frame: Line): boolean {
  return frame['type'] === 'control_response';
}

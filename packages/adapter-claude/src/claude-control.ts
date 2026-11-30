/**
 * The interactive channel for `claude -p`, over the stream-json control protocol.
 *
 * VERIFIED 2026-11-28 against `claude 2.1.332` (test/fixtures/claude-control-question.ndjson).
 *
 * `claude -p` is fully non-interactive, and its tool profile has the interactive
 * tools REMOVED — so a headless claude cannot ask at all, and the model that tries
 * (`AskUserQuestion`, and `ToolSearch`-ing for `ask_user`) collects a refusal.
 * One flag changes that: `--permission-prompt-tool stdio` makes the CLI present
 * itself as a permission consumer, which re-adds `AskUserQuestion`,
 * `EnterPlanMode` and `ExitPlanMode` to `system/init`'s `tools[]` AND routes their
 * asks to us as `can_use_tool` frames:
 *
 *   {"type":"control_request","request_id":"<id>",
 *    "request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion",
 *               "input":{"questions":[{"question":"..","header":"..",
 *                         "options":[{"label":"..","description":".."}],
 *                                       "multiSelect":false}]},
 *               "requires_user_interaction":true}}
 *
 * We answer on the SAME pipe, and the answer is what releases the tool:
 *
 *   {"type":"control_response","response":{"subtype":"success","request_id":"<id>",
 *    "response":{"behavior":"allow",
 *                "updatedInput":{"questions":[...],"answers":{"<question>":"<label>"}}}}}
 *
 * Three facts that had to be MEASURED, not assumed:
 *
 *   1. The prompt must arrive as a `user` frame on stdin (`--input-format
 *      stream-json`). With the prompt as an argv positional the CLI never reads
 *      stdin as a control pipe, and the ask dies as
 *      `Tool permission request failed: AbortError: Stream closed`.
 *   2. An ask BLOCKS the turn, and the answer resumes the SAME turn — unlike
 *      `agy`, whose question ends the turn. So `behaviour: 'blocking'`.
 *   3. The CLI does NOT exit after `result` while stdin is open; closing stdin
 *      when the turn ends is what lets it exit cleanly (probe: exit 0).
 *
 * `answers` is keyed by the QUESTION TEXT (not an index or an id), so a question's
 * prompt is its stable key on the way back.
 */
import type {
  AttentionOption,
  AttentionOutcome,
  AttentionRequestDraft,
  Question,
} from '@dirijen/core/adapter';
import { type ControlSpec, type Line, str } from '@dirijen/exec';

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** `<question><option>`, 1-based — stable, and it is what a UI sends back. */
const optionKey = (question: number, option: number): string => `q${question + 1}o${option + 1}`;

/** The questions a `can_use_tool` input carries, or `[]` when it carries none. */
function questionsFrom(input: Record<string, unknown>): { questions: Question[]; raw: unknown[] } {
  const raw = Array.isArray(input.questions) ? input.questions : [];
  const questions: Question[] = [];
  for (const [index, element] of raw.entries()) {
    const frame = asRecord(element);
    const prompt = str(frame?.question);
    if (!frame || !prompt) continue;

    const options: AttentionOption[] = [];
    // An empty option list means a FREE-TEXT question, which is why the length
    // check is here and not a truthiness check on `options`.
    const rawOptions = Array.isArray(frame.options) ? frame.options : [];
    for (const [position, rawOption] of rawOptions.entries()) {
      const option = asRecord(rawOption);
      const label = str(option?.label);
      if (!option || !label) continue;
      const detail = str(option.description);
      options.push({
        id: optionKey(index, position),
        label,
        kind: 'other',
        severity: 'normal',
        ...(detail === undefined ? {} : { detail }),
      });
    }

    const header = str(frame.header);
    questions.push({
      id: `q${index + 1}`,
      prompt,
      multi: frame.multiSelect === true,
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
  const detail = questions
    .map((question) => {
      const options = question.options?.map((option) => `  - ${option.label}`).join('\n');
      return options ? `${question.prompt}\n${options}` : question.prompt;
    })
    .join('\n');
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
  const tool = str(request.tool_name) ?? 'tool';
  const input = asRecord(request.input) ?? {};
  const command = str(input.command);
  const path = str(input.file_path) ?? str(input.path) ?? str(input.notebook_path);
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
      const value = outcome.values[question.id] ?? outcome.values[question.prompt];
      if (value !== undefined) answers[question.prompt] = value;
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
  const requestId = str(asRecord(draft.native)?.requestId);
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
    const raw = asRecord(draft.native)?.questions ?? [];
    return replyEnvelope(requestId, { behavior: 'allow', updatedInput: { questions: raw, answers } });
  }

  const allowed =
    outcome.type === 'approved' ||
    outcome.type === 'submitted' ||
    (outcome.type === 'selected' && outcome.optionId !== 'deny');
  if (allowed) {
    // An approval may carry the input the user edited (updatedInput); otherwise the original stands.
    const original = asRecord(asRecord(draft.native)?.input) ?? {};
    const edited = outcome.type === 'approved' ? asRecord(outcome.input) : undefined;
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
  if (line.type !== 'control_response') return null;
  const body = asRecord(line.response);
  if (body?.request_id !== requestId) return null;
  return body.subtype === 'success';
}

/** The spec-declared vocabulary. The transport holds none of these field names. */
export const claudeControl: ControlSpec = {
  ask: (frame: Line): AttentionRequestDraft | null => {
    if (frame.type !== 'control_request') return null;
    const request = asRecord(frame.request);
    if (request?.subtype !== 'can_use_tool') return null;
    const requestId = str(frame.request_id) ?? '';
    const input = asRecord(request.input) ?? {};
    const tool = str(request.tool_name) ?? '';
    if (tool === 'AskUserQuestion') return questionDraft(input, requestId, tool);
    return approvalDraft(request, requestId);
  },
  reply: claudeReply,
  // The CLI acks our own requests on this pipe. Bookkeeping, not conversation.
  ack: (frame: Line) => frame.type === 'control_response',
};

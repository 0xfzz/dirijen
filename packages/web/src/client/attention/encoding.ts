/**
 * Answer encoding (ch. 9 §9.2, §9.5 rule 2).
 *
 * Every body leaves through one of these helpers, and **every one carries
 * `request.generation` and `request.sessionId`**. That is the rule that makes a
 * stale answer impossible to apply: core rejects an answer whose generation is
 * not the request's current generation, so an old card cannot silently overwrite
 * a newer decision. Building bodies by hand is how that field gets forgotten, so
 * the cards never do it.
 *
 * `timed_out` is deliberately absent: it is a fact core reports, never something
 * a person presses.
 */
import type {
  AttentionAnswerBody,
  AttentionOutcome,
  AttentionRequest,
} from '../../shared/api.ts';
import type { AttentionOutcomeType } from './contract.ts';

/** The identity every answer must carry: the request it answers, and its generation. */
function envelope(request: AttentionRequest): { sessionId: string; generation: number } {
  return { sessionId: request.sessionId, generation: request.generation };
}

/** A flat option click — the answer `permission`, `plan`, `trust` and `limit` use. */
export function selectedBody(request: AttentionRequest, optionId: string): AttentionAnswerBody {
  return { type: 'selected', optionId, ...envelope(request) };
}

/** A question answer: one value per question id (a string, or a string[] for `multi`). */
export function answersBody(
  request: AttentionRequest,
  values: Record<string, string | string[]>,
): AttentionAnswerBody {
  return { type: 'answers', values, ...envelope(request) };
}

/** A structured form submission — arbitrary JSON the form card built. */
export function submittedBody(
  request: AttentionRequest,
  values: Record<string, unknown>,
): AttentionAnswerBody {
  return { type: 'submitted', values, ...envelope(request) };
}

/**
 * Approve.
 *
 * Core's `{ type: 'approved', input? }` carries an `updatedInput` when a person
 * edits a tool call before approving it, but interface C's `toOutcome` drops any
 * payload for `approved` (`src/server/wire.ts`), so this helper sends none rather
 * than pretend an edit travels. Edit-then-approve is also a v1 non-goal (no
 * diff-review UI), so nothing is lost today — but it is a wire gap worth knowing.
 */
export function approvedBody(request: AttentionRequest): AttentionAnswerBody {
  return { type: 'approved', ...envelope(request) };
}

/** Reject the ask. Distinct from `cancelled`: a reject may be persisted by the harness. */
export function rejectedBody(request: AttentionRequest): AttentionAnswerBody {
  return { type: 'rejected', ...envelope(request) };
}

/**
 * Cancel the turn, leaving no saved decision.
 *
 * `cancelled` MUST stay distinct from `rejected` (§9.2.1): some harnesses save a
 * rejection thread-wide, so collapsing them would persist a denial the user never
 * chose.
 */
export function cancelledBody(request: AttentionRequest): AttentionAnswerBody {
  return { type: 'cancelled', ...envelope(request) };
}

/** Defer — only ever offered when `request.canDefer` is true. */
export function deferredBody(request: AttentionRequest): AttentionAnswerBody {
  return { type: 'deferred', ...envelope(request) };
}

/** What a card is asking to do, so the dispatcher can gate a control in one place. */
export type AnswerIntent =
  | { kind: 'option'; optionId: string }
  | { kind: 'answers'; values: Record<string, string | string[]> }
  | { kind: 'submitted'; values: Record<string, unknown> }
  | { kind: 'approved' }
  | { kind: 'rejected' }
  | { kind: 'cancelled' }
  | { kind: 'deferred' };

/** The outcome type an intent produces — used to gate the intent against `outcomes`. */
export function intentOutcome(intent: AnswerIntent): AttentionOutcomeType {
  switch (intent.kind) {
    case 'option':
      return 'selected';
    case 'answers':
      return 'answers';
    case 'submitted':
      return 'submitted';
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'rejected';
    case 'cancelled':
      return 'cancelled';
    case 'deferred':
      return 'deferred';
  }
}

/** Encode an intent into the wire body, always stamping the request identity. */
export function encodeIntent(request: AttentionRequest, intent: AnswerIntent): AttentionAnswerBody {
  switch (intent.kind) {
    case 'option':
      return selectedBody(request, intent.optionId);
    case 'answers':
      return answersBody(request, intent.values);
    case 'submitted':
      return submittedBody(request, intent.values);
    case 'approved':
      return approvedBody(request);
    case 'rejected':
      return rejectedBody(request);
    case 'cancelled':
      return cancelledBody(request);
    case 'deferred':
      return deferredBody(request);
  }
}

/** One-line, plain-text summary of a settled outcome for the transcript. */
export function outcomeSummary(outcome: AttentionOutcome): string {
  switch (outcome.type) {
    case 'selected':
      return `answered with "${outcome.optionId}"`;
    case 'answers':
      return 'answered';
    case 'submitted':
      return 'form submitted';
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'declined';
    case 'cancelled':
      return 'cancelled';
    case 'timed_out':
      return 'timed out — denied by default';
    case 'deferred':
      return 'deferred';
  }
}
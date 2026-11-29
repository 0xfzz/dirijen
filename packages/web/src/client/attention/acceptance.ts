/**
 * Acceptance is a **value**, not an exception (ch. 9 §9.10, ch. 7 §8.6).
 *
 * `answerAttention` resolves HTTP 200 even for a request core has never heard of,
 * and carries the result in `acceptance`. So every one of the seven values needs
 * its own visible, honest message. The dangerous failure mode this file exists to
 * prevent is a stale answer that reads as success: if `stale_generation` looked
 * like `accepted`, a person would believe their click changed a decision it
 * never reached.
 *
 * Only `accepted` is success. Everything else says so in the first clause.
 */
import type { Acceptance } from '../../shared/api.ts';

export type FeedbackTone = 'success' | 'info' | 'warning' | 'error';

export interface AcceptanceMessage {
  /** The one word the control's result must lead with. */
  headline: string;
  /** A sentence or two of plain text: what happened, and what it means for you. */
  body: string;
  tone: FeedbackTone;
  /** `accepted` — the only value a caller may treat as "it landed". */
  ok: boolean;
}

/** Does this acceptance mean the decision was applied? Only `accepted` does. */
export function isAccepted(acceptance: Acceptance): boolean {
  return acceptance === 'accepted';
}

const MESSAGES: Record<Acceptance, AcceptanceMessage> = {
  accepted: {
    headline: 'Answer delivered',
    tone: 'success',
    ok: true,
    body: 'The agent received your decision. The turn carries on from here.',
  },
  already_answered: {
    headline: 'Already answered',
    tone: 'info',
    ok: false,
    body: 'Another tab — or an older card — answered this request first. Your click did not change the decision.',
  },
  stale_generation: {
    headline: 'Out of date — not applied',
    tone: 'warning',
    ok: false,
    body: 'This card was drawn from an older generation of the request, so core refused the answer. Nothing was recorded; answer the current card instead.',
  },
  unknown_request: {
    headline: 'Request not found',
    tone: 'warning',
    ok: false,
    body: 'Core has no record of this request. It may have been answered elsewhere or the session was closed.',
  },
  expired: {
    headline: 'Expired — denied by default',
    tone: 'warning',
    ok: false,
    body: 'The request timed out before your answer arrived. An unanswered request denies by default, so the turn continued without it.',
  },
  not_supported: {
    headline: 'Not offered by this harness',
    tone: 'error',
    ok: false,
    body: 'This harness cannot accept that kind of answer, so nothing was recorded. Use one of the controls it does support.',
  },
  not_permitted: {
    headline: 'Refused by policy',
    tone: 'error',
    ok: false,
    body: 'A policy forbids this answer. Nothing was recorded. Review the policy if the decision should be allowed.',
  },
};

/** Map an acceptance value to a message that can never be mistaken for success. */
export function describeAcceptance(acceptance: Acceptance): AcceptanceMessage {
  return MESSAGES[acceptance];
}

/** A thrown answer attempt is a different fact from a refused acceptance value. */
export interface FailureMessage {
  headline: string;
  body: string;
  tone: 'error';
  ok: false;
}

export function failureMessage(reason: string): FailureMessage {
  return {
    headline: 'Could not send',
    tone: 'error',
    ok: false,
    body: reason,
  };
}

/** The one shape the card wrapper renders, whichever path produced it. */
export type AnswerFeedback = AcceptanceMessage | FailureMessage;

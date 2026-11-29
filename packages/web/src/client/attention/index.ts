/**
 * The attention UI module (PLAN §10 slice W4).
 *
 * Public surface: the dispatcher the thread renders, the gating helpers, the
 * answer encoders, and the acceptance vocabulary. Everything else is internal to
 * the card set on purpose — a caller should not need to know which card a kind
 * maps to.
 */
export { AttentionCard, type AttentionCardProps } from './dispatcher.tsx';
export { gatesFor, canOffer, alwaysAllowLabel, persistenceExplanation, PERSISTENCE_LABEL } from './capabilities.ts';
export type { AttentionCapabilities, AttentionGates, Persistence } from './capabilities.ts';
export {
  encodeIntent,
  intentOutcome,
  outcomeSummary,
  selectedBody,
  answersBody,
  submittedBody,
  approvedBody,
  rejectedBody,
  cancelledBody,
  deferredBody,
} from './encoding.ts';
export type { AnswerIntent } from './encoding.ts';
export { describeAcceptance, failureMessage, isAccepted } from './acceptance.ts';
export type { AcceptanceMessage, AnswerFeedback, FailureMessage, FeedbackTone } from './acceptance.ts';
export { FeedbackBanner } from './feedback-banner.tsx';
export type { AttentionRequestView } from './types.ts';
export { KIND_LABEL, kindLabel } from './card-shell.tsx';
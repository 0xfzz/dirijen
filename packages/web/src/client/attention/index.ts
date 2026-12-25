/**
 * The attention UI module (PLAN §10 slice W4).
 *
 * Public surface: the dispatcher the thread renders, the gating helpers, the
 * answer encoders, and the acceptance vocabulary. Everything else is internal to
 * the card set on purpose — a caller should not need to know which card a kind
 * maps to.
 */

export type { AcceptanceMessage, AnswerFeedback, FailureMessage, FeedbackTone } from './acceptance.ts';
export { describeAcceptance, failureMessage, isAccepted } from './acceptance.ts';
export type { AttentionCapabilities, AttentionGates, Persistence } from './capabilities.ts';
export {
  alwaysAllowLabel,
  canOffer,
  gatesFor,
  PERSISTENCE_LABEL,
  persistenceExplanation,
} from './capabilities.ts';
export {
  ATTENTION_KIND_SPEC,
  AttentionKindIcon,
  type AttentionKindSpec,
  attentionKindSpec,
  KIND_LABEL,
  kindLabel,
  useExpiryCountdown,
  useNow,
} from './card-shell.tsx';
export { AttentionClockProvider, type AttentionClockProviderProps } from './clock.tsx';
export { AttentionCard, type AttentionCardProps } from './dispatcher.tsx';
export type { AnswerIntent, OutcomeLabelContext } from './encoding.ts';
export {
  answersBody,
  approvedBody,
  cancelledBody,
  deferredBody,
  encodeIntent,
  intentOutcome,
  outcomeSummary,
  rejectedBody,
  selectedBody,
  submittedBody,
} from './encoding.ts';
export { FeedbackBanner } from './feedback-banner.tsx';
export type { AttentionRequestView } from './types.ts';

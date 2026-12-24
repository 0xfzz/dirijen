/**
 * MODELED — mirrors the attention answer rules in
 * `packages/runtime/src/attention.ts` (`answer`, `release`, `expireSession`,
 * `awaitAnswer` outcomes). Direct import is blocked: `attention.ts` imports
 * `effect`, whose bundled sources exceed TLA-ts's program-size limit, and the
 * router is coupled to Effect, the store, bus, policy and clock, so the request
 * lifecycle is abstracted here.
 *
 * State: `phase`, `generation`, `outcome`, `answerCount`, `lastResult`,
 * `lastGeneration`, `lastOrigin`.
 * Bounds: phases `pending|answered|expired`; generations 1..2; outcomes
 * `accepted|rejected|cancelled`; origins consumer/self.
 * No constraints or symmetry reductions.
 * Exclusions: waiter Deferred racing, policy pre-answers, persistence/bus hooks.
 */
type Phase = 'pending' | 'answered' | 'expired';
type Outcome = 'accepted' | 'rejected' | 'cancelled';
type AnswerResult =
  | 'none'
  | 'accepted'
  | 'already_answered'
  | 'expired'
  | 'stale_generation'
  | 'not_permitted';

let phase: Phase = 'pending';
let generation: 1 | 2 = 1;
let outcome: Outcome = 'cancelled';
let answerCount = 0;
let lastResult: AnswerResult = 'none';
let lastGeneration: 1 | 2 = 1;
let lastOrigin: 'consumer' | 'self' = 'consumer';

export const raise = () => {
  phase = 'pending';
  generation = 1;
  outcome = 'cancelled';
  answerCount = 0;
  lastResult = 'none';
};

export const answer = (
  suppliedGeneration: 1 | 2,
  origin: 'consumer' | 'self',
  selected: 'accepted' | 'rejected',
) => {
  lastGeneration = suppliedGeneration;
  lastOrigin = origin;
  if (origin === 'self') {
    lastResult = 'not_permitted';
    return;
  }
  if (suppliedGeneration !== generation) {
    lastResult = 'stale_generation';
    return;
  }
  if (phase === 'answered') {
    lastResult = 'already_answered';
    return;
  }
  if (phase === 'expired') {
    lastResult = 'expired';
    return;
  }
  phase = 'answered';
  outcome = selected;
  answerCount = 1;
  lastResult = 'accepted';
};

export const expire = () => {
  lastOrigin = 'consumer';
  lastGeneration = generation;
  if (phase !== 'pending') {
    lastResult = phase === 'answered' ? 'already_answered' : 'expired';
    return;
  }
  phase = 'expired';
  outcome = 'cancelled';
  lastResult = 'expired';
};

export const release = () => {
  lastOrigin = 'consumer';
  lastGeneration = generation;
  if (phase !== 'pending') {
    lastResult = phase === 'answered' ? 'already_answered' : 'expired';
    return;
  }
  phase = 'answered';
  outcome = 'cancelled';
  answerCount = 1;
  lastResult = 'accepted';
};

export const atMostOneAnswer = () => answerCount <= 1 && (phase === 'answered') === (answerCount === 1);

export const expiredNeverHasAnswer = () => phase !== 'expired' || answerCount === 0;

export const acceptedOnlyFromPendingByCurrentConsumer = () =>
  lastResult !== 'accepted' ||
  (phase === 'answered' &&
    lastOrigin === 'consumer' &&
    lastGeneration === generation &&
    (outcome === 'accepted' || outcome === 'rejected' || outcome === 'cancelled'));

export const staleGenerationNeverAccepted = () =>
  lastResult !== 'stale_generation' || lastGeneration !== generation;

export const selfAnswerNeverAccepted = () => lastResult !== 'not_permitted' || lastOrigin === 'self';

export const alreadyAnsweredIsIdempotent = () => lastResult !== 'already_answered' || answerCount === 1;

export const expiredAnswerRejected = () => lastResult !== 'expired' || phase === 'expired';

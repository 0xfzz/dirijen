/**
 * MODELED — mirrors the mailbox status rules in
 * `packages/coordination/src/mailbox.ts` (`send`, `reply`, `expire`, `inbox`,
 * `ack`) and the conditional SQL updates in
 * `packages/coordination/src/store/messages.ts` (`answerQuestion`,
 * `expireQuestion`, `markMessagesDelivered`). Direct import is blocked:
 * `mailbox.ts` imports `ids.ts`, which loads `node:crypto` (TLA-ts cannot
 * load).
 *
 * State: `kind`, `status`, `answerCount`, `deliveryCount`.
 * Bounds: message kinds `question|escalation|instruction`, statuses
 * `pending|delivered|answered|expired`, bounded counts 0..1.
 * No constraints or symmetry reductions.
 * Exclusions: persistence, idempotency table, journal events, waiters, bytes caps.
 */
type Kind = 'question' | 'escalation' | 'instruction';
type Status = 'pending' | 'delivered' | 'answered' | 'expired';

let kind: Kind = 'question';
let status: Status = 'pending';
let answerCount = 0;
let deliveryCount = 0;

const answerable = () => kind === 'question' || kind === 'escalation';
const openQuestion = () => answerable() && (status === 'pending' || status === 'delivered');

export const send = (nextKind: Kind) => {
  kind = nextKind;
  status = 'pending';
  answerCount = 0;
  deliveryCount = 0;
};

export const deliver = () => {
  if (status !== 'pending') return;
  if (kind === 'question' || kind === 'escalation') return;
  if (deliveryCount >= 1) return;
  status = 'delivered';
  deliveryCount += 1;
};

export const reply = () => {
  if (!openQuestion()) return;
  if (answerCount >= 1) return;
  status = 'answered';
  answerCount += 1;
};

export const expire = () => {
  if (!openQuestion()) return;
  status = 'expired';
};

export const atMostOneAnswer = () => answerCount <= 1;

export const answerOnlyOnQuestion = () => answerCount === 0 || answerable();

export const deliveryOnlyOnNonQuestion = () => deliveryCount === 0 || !answerable();

export const expiredHasNoAnswer = () => status !== 'expired' || answerCount === 0;

export const answeredImpliesOneAnswer = () => (status === 'answered') === (answerCount === 1);

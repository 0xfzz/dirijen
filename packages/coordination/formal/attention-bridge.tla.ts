/**
 * MODELED — mirrors the bridge escalation/resolution rules in
 * `packages/coordination/src/attention.ts` (`createAttentionBridge.escalate`,
 * `resolve`, `transitionParticipant` patch, remaining-escalation guard) and
 * the runtime `attention.expired` reconciliation path in
 * `packages/coordination/src/watch/handlers.ts` (`reconcileRuntimeAttention` +
 * blocked-to-running transition). Direct import is blocked: `attention.ts`
 * imports `ids.ts`, which loads `node:crypto` (TLA-ts cannot load), and the
 * module also depends on the SQL store, mailbox/journal Effect fibers and the
 * live runtime `Dirijen.attention.answer`, so the bridge protocol is abstracted
 * here.
 *
 * State: `pState` (`running|waiting|blocked` active subset of
 * `ParticipantState`), `m1`/`m2` escalation message status
 * (`none|pending|answered|expired`).
 * Actions: `parkWaiting`, `escalate(slot)`, `runtimeExpired(slot)`,
 * `resolveMessage(slot, runtimeAnswer)`.
 * Bounds: one participant; at most 2 escalation messages; statuses limited to
 * `pending|answered|expired` (escalations never become `delivered` because
 * `markMessagesDelivered` excludes question/escalation kinds); active
 * participant states only.
 * No constraints or symmetry reductions.
 * Exclusions: non-escalation message kinds, mailbox/journal SQL persistence,
 * hooks `beforeEscalate`, journal dedupe of `attention.resolved`, the
 * runtime `dirijen.attention.answer` transport, `composeEscalationBody` /
 * `attentionOutcomeSummary` formatting, `DEFAULT_ESCALATION_DELEGATION_POLICY`
 * (covered by pure rules tests), concurrent replies (first-answer-wins is
 * represented by the single status transition).
 */
import { TLA } from 'tla-ts';

type ActiveState = 'running' | 'waiting' | 'blocked';
type MsgStatus = 'none' | 'pending' | 'answered' | 'expired';
type Slot = 'm1' | 'm2';
type RuntimeAnswer = 'accepted' | 'rejected';

let pState: ActiveState = 'running';
let m1: MsgStatus = 'none';
let m2: MsgStatus = 'none';

const statusOf = (slot: Slot): MsgStatus => (slot === 'm1' ? m1 : m2);
const setStatus = (slot: Slot, status: MsgStatus): void => {
  if (slot === 'm1') m1 = status;
  else m2 = status;
};
const pendingEscalations = () => (m1 === 'pending' ? 1 : 0) + (m2 === 'pending' ? 1 : 0);

/** Models the active participants that can raise attention (session running/waiting/blocked). */
export const parkWaiting = () => {
  if (pState !== 'running') return;
  if (pendingEscalations() > 0) return;
  pState = 'waiting';
};

export const escalate = (slot: Slot) => {
  if (statusOf(slot) !== 'none') return;
  if (pState !== 'running' && pState !== 'waiting' && pState !== 'blocked') return;
  setStatus(slot, 'pending');
  if (pState === 'running' || pState === 'waiting') pState = 'blocked';
};

export const runtimeExpired = (slot: Slot) => {
  if (statusOf(slot) !== 'pending') return;
  setStatus(slot, 'expired');
  if (pState === 'blocked' && pendingEscalations() === 0) {
    pState = 'running';
  }
};

export const resolveMessage = (slot: Slot, runtimeAnswer: RuntimeAnswer) => {
  if (statusOf(slot) !== 'pending') return;
  if (runtimeAnswer !== 'accepted') return;
  setStatus(slot, 'answered');
  if (pState === 'blocked' && pendingEscalations() === 0) {
    pState = 'running';
  }
};

export const blockedExactlyWhenPendingEscalations = () => (pState === 'blocked') === pendingEscalations() > 0;

export const runningOrWaitingHaveNoPendingEscalations = () =>
  pState === 'blocked' || pendingEscalations() === 0;

export const atMostOnePendingPerSlot = () => pendingEscalations() <= 2;

export const answeredStatusIsSticky = TLA.always(
  (before: { m1: MsgStatus; m2: MsgStatus }) =>
    (before.m1 !== 'answered' || m1 === 'answered') && (before.m2 !== 'answered' || m2 === 'answered'),
);

export const expiredStatusIsSticky = TLA.always(
  (before: { m1: MsgStatus; m2: MsgStatus }) =>
    (before.m1 !== 'expired' || m1 === 'expired') && (before.m2 !== 'expired' || m2 === 'expired'),
);

export const unblockOnlyWhenNoPendingEscalations = TLA.always(
  (before: { pState: ActiveState; m1: MsgStatus; m2: MsgStatus }) =>
    !(before.pState === 'blocked' && pState === 'running') ||
    (pendingEscalations() === 0 &&
      (before.m1 !== 'answered' || m1 === 'answered') &&
      (before.m2 !== 'answered' || m2 === 'answered')),
);

export const escalateCanOnlyBlockActiveParticipants = TLA.always(
  (before: { pState: ActiveState }) =>
    !(pState === 'blocked' && before.pState !== 'blocked') || pendingEscalations() > 0,
);

/**
 * MODELED — mirrors coordination run-envelope lifecycle in
 * `packages/coordination/src/runs.ts` (`createRunService`: create/idempotency,
 * hook cancellation, update, close, active-run cancellation) and the
 * `coord_runs` state vocabulary. Direct import is blocked: `runs.ts` imports
 * `ids.ts`, which loads `node:crypto` (TLA-ts cannot load); SQL/journal/hooks
 * are abstracted.
 *
 * State: `exists`, `runState` (`active|completed|failed|cancelled`),
 * `hookReject`, `lastCloseTarget`, `lastCancelFlag`, `cancelCalls` 0..2,
 * `journalSeq` 0..4, `participantCreated`, `lastOp`, `lastError`,
 * `deadlineAt` (`none|set`), `requestedDeadline` (`none|set`).
 * Actions: `toggleHookReject`, `create`, `createAgain`, `update`, `close`.
 * Bounds: one run; at most 4 mutating calls (journaled mutations bounded to 4);
 * one hook decision; at most 2 cancelling closes and one cancellation callback
 * per close; binary deadline presence.
 * Properties: empty cwd is invalid; hook rejection creates nothing; repeat
 * create returns the existing run without a second journal event; update/close
 * on a missing run returns not_found; close records exactly the requested
 * terminal state; failed/cancelled close invokes cancellation unless
 * `cancelActive === false`; successful mutations append exactly one journal
 * event; active runs keep their identity/participant creation only once;
 * create propagates the requested deadline into the run envelope.
 * Exclusions: SQL schema/transactions, real journal ordering, hook payload
 * details, metadata persistence, run listing filters.
 */
import { TLA } from 'tla-ts';

type RunState = 'active' | 'completed' | 'failed' | 'cancelled';
type Op = 'none' | 'toggle' | 'create' | 'create_again' | 'update' | 'close';
type Target = 'completed' | 'failed' | 'cancelled';

let exists = false;
let runState: RunState = 'active';
let hookReject = false;
let lastCloseTarget: Target = 'completed';
let lastCancelFlag = true;
let cancelCalls: 0 | 1 | 2 = 0;
let journalSeq: 0 | 1 | 2 | 3 | 4 = 0;
let ops: 0 | 1 | 2 | 3 | 4 = 0;
let participantCreated = false;
let lastOp: Op = 'none';
let lastError: 'none' | 'invalid' | 'unauthorised' | 'not_found' = 'none';
let lastCreateHadCwd = true;
let deadlineAt: 'none' | 'set' = 'none';
let requestedDeadline: 'none' | 'set' = 'none';

export const toggleHookReject = () => {
  lastOp = 'toggle';
  hookReject = !hookReject;
};

export const create = (hasCwd: boolean, hasDeadline: 'none' | 'set') => {
  if (ops >= 4) return;
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
  lastOp = 'create';
  lastCreateHadCwd = hasCwd;
  requestedDeadline = hasDeadline;
  if (!hasCwd) {
    lastError = 'invalid';
    return;
  }
  if (hookReject) {
    lastError = 'unauthorised';
    return;
  }
  lastError = 'none';
  if (exists) return;
  exists = true;
  runState = 'active';
  deadlineAt = hasDeadline;
  participantCreated = true;
  journalSeq = (journalSeq + 1) as 0 | 1 | 2 | 3 | 4;
};

export const createAgain = () => {
  if (ops >= 4) return;
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
  lastOp = 'create_again';
  lastError = 'none';
  if (!exists) return;
};

export const update = (nextState: RunState) => {
  if (ops >= 4) return;
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
  lastOp = 'update';
  if (!exists) {
    lastError = 'not_found';
    return;
  }
  lastError = 'none';
  runState = nextState;
  journalSeq = (journalSeq + 1) as 0 | 1 | 2 | 3 | 4;
};

export const close = (target: Target, cancelActive: boolean) => {
  if (ops >= 4) return;
  if ((target === 'failed' || target === 'cancelled') && cancelActive && cancelCalls >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
  lastOp = 'close';
  lastCloseTarget = target;
  lastCancelFlag = cancelActive;
  if (!exists) {
    lastError = 'not_found';
    return;
  }
  lastError = 'none';
  runState = target;
  journalSeq = (journalSeq + 1) as 0 | 1 | 2 | 3 | 4;
  if ((target === 'failed' || target === 'cancelled') && cancelActive) {
    cancelCalls = (cancelCalls + 1) as 0 | 1 | 2;
  }
};

export const createKeepsExisting = () =>
  lastOp !== 'create_again' || !exists || (journalSeq <= 4 && participantCreated);

export const missingRunErrors = () => {
  if (lastOp !== 'update' && lastOp !== 'close') return true;
  return exists || lastError === 'not_found';
};

export const closeMatchesTarget = () => lastOp !== 'close' || !exists || runState === lastCloseTarget;

export const cancelCallbackFollowsPolicy = TLA.always(
  (before: { cancelCalls: 0 | 1 | 2 }) =>
    lastOp !== 'close' ||
    !exists ||
    cancelCalls ===
      before.cancelCalls +
        ((lastCloseTarget === 'failed' || lastCloseTarget === 'cancelled') && lastCancelFlag ? 1 : 0),
);

export const successfulMutationJournals = TLA.always(
  (before: { exists: boolean; journalSeq: 0 | 1 | 2 | 3 | 4 }) => {
    if (lastOp === 'toggle') return true;
    if (lastOp === 'create') {
      if (!lastCreateHadCwd || hookReject) return journalSeq === before.journalSeq;
      if (before.exists) return journalSeq === before.journalSeq;
      return journalSeq === before.journalSeq + 1;
    }
    if (lastOp === 'update' || lastOp === 'close') {
      if (!before.exists) return journalSeq === before.journalSeq;
      return journalSeq === before.journalSeq + 1;
    }
    return true;
  },
);

export const invalidInputsNeverCreate = TLA.always((before: { exists: boolean }) => {
  if (lastOp !== 'create' || lastCreateHadCwd) return true;
  return before.exists ? exists : !exists;
});

export const rejectedHookNeverCreates = TLA.always((before: { exists: boolean }) => {
  if (lastOp !== 'create' || lastError !== 'unauthorised') return true;
  return before.exists ? exists : !exists;
});

export const createPropagatesDeadline = TLA.always((before: { exists: boolean }) => {
  if (lastOp !== 'create') return true;
  if (lastError === 'invalid' || lastError === 'unauthorised') return true;
  if (before.exists) return true;
  return deadlineAt === requestedDeadline;
});

export const journalBounded = () => journalSeq <= 4 && cancelCalls <= 2 && ops <= 4;

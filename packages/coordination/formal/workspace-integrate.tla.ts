/**
 * MODELED — mirrors the lease/integration rules in
 * `packages/coordination/src/workspace.ts` (`create`, `integrate`,
 * `cleanupWorktree`, strategy/conflict handling) under the repository lock of
 * `src/lock/repository-lock.ts`, together with the integration guard and mark in
 * `packages/coordination/src/integrate/workspace.ts` (`integrateWorkspace`:
 * `lease.integratedAt` check, `markWorkspaceIntegrated`, dry-run/conflict
 * gating). Direct import is blocked: these modules import `node:path`,
 * `@dirijen/platform` and `effect`; git CLI process execution and SQL rules are
 * replicated here; two callers model the broker's concurrent request fan-out.
 * The guard and mark are inside the per-root integration lock, with the
 * `integratedAt` check re-read after acquiring the lock. The cross-process side
 * of the lock is checked separately in `repo-lock.tla.ts`.
 *
 * State: `lease` (`none|active|readonly`), `worktreeExists`, `rootMid`,
 * `w1Phase`/`w2Phase` (`idle|checked|running|done`), `lockOwner`
 * (`none|w1|w2`), `marks` (0..2), `everIntegrated`, `lastResult`,
 * `lastDryRun`, `lastKeepWorktree`, `lastRootMid`.
 * Actions: `createLease(readonly, rootMid)`, `setRootMidOp(value)`,
 * `checkIntegrate(worker)`, `acquireLock(worker)`, `finishIntegrate(worker,
 * strategy, dryRun, keepWorktree, conflictOutcome)`.
 * Bounds: one lease / one resolved `rootCwd` lock key; two concurrent callers;
 * strategies `merge|cherry-pick|patch|discard`; conflict outcome chosen
 * nondeterministically (environment); at most 2 integration calls; git index
 * aborts and staging worktrees abstracted.
 * No constraints or symmetry reductions.
 * Exclusions: git command execution/timeout/output cap, `snapshotWorktree`
 * git mutations, staging worktree path/random suffix, `keepConflict` git abort
 * vs index retention state, `discard` worktree paths/branch names, `diff`,
 * `ensureInside` containment, commit identity/hooks/signing and root restore
 * (`test/integration-identity.test.ts`), provisioning, hooks `beforeIntegrate`/`afterIntegrate`,
 * journal events, `participant.workspace` store copy update, `fromParticipantId`
 * stacking, knowledge of distinct `rootCwd` keys (one lock key modeled).
 */
import { TLA } from 'tla-ts';

type Worker = 'w1' | 'w2';
type Phase = 'idle' | 'checked' | 'running' | 'done';
type LockOwner = 'none' | 'w1' | 'w2';
type LeaseKind = 'none' | 'active' | 'readonly';
type Strategy = 'merge' | 'cherry-pick' | 'patch' | 'discard';
type LastResult = 'none' | 'integrated' | 'discarded' | 'conflict' | 'error';

let lease: LeaseKind = 'none';
let worktreeExists = false;
let rootMid = false;
let w1Phase: Phase = 'idle';
let w2Phase: Phase = 'idle';
let lockOwner: LockOwner = 'none';
let marks: 0 | 1 | 2 = 0;
let everIntegrated = false;
let lastResult: LastResult = 'none';
let lastDryRun = false;
let lastKeepWorktree = false;
let lastRootMid = false;

const phaseOf = (worker: Worker): Phase => (worker === 'w1' ? w1Phase : w2Phase);
const setPhase = (worker: Worker, next: Phase): void => {
  if (worker === 'w1') w1Phase = next;
  else w2Phase = next;
};
const bumpMarks = (): void => {
  marks = marks === 0 ? 1 : 2;
};

export const createLease = (readonly: boolean, rootMidFlag: boolean) => {
  if (lease !== 'none') return;
  lease = readonly ? 'readonly' : 'active';
  worktreeExists = true;
  rootMid = rootMidFlag;
};

export const setRootMidOp = (value: boolean) => {
  if (lease === 'none') return;
  rootMid = value;
};

export const checkIntegrate = (worker: Worker) => {
  if (lease === 'none') return;
  if (phaseOf(worker) !== 'idle') return;
  if (marks > 0) {
    lastResult = 'error';
    setPhase(worker, 'done');
    return;
  }
  setPhase(worker, 'checked');
};

export const acquireLock = (worker: Worker) => {
  if (phaseOf(worker) !== 'checked') return;
  if (lockOwner !== 'none') return;
  lockOwner = worker;
  setPhase(worker, 'running');
};

export const finishIntegrate = (
  worker: Worker,
  strategy: Strategy,
  dryRun: boolean,
  keepWorktree: boolean,
  conflictOutcome: boolean,
) => {
  if (lockOwner !== worker) return;
  if (phaseOf(worker) !== 'running') return;
  if (marks > 0) {
    lastResult = 'error';
    lockOwner = 'none';
    setPhase(worker, 'done');
    return;
  }
  lastDryRun = dryRun;
  lastKeepWorktree = keepWorktree;
  lastRootMid = rootMid;

  if (strategy === 'discard') {
    if (!dryRun && !keepWorktree) worktreeExists = false;
    if (!dryRun) bumpMarks();
    lastResult = 'discarded';
    lockOwner = 'none';
    setPhase(worker, 'done');
    return;
  }
  if (lease === 'readonly') {
    lastResult = 'error';
    lockOwner = 'none';
    setPhase(worker, 'done');
    return;
  }
  if (!worktreeExists) {
    lastResult = 'error';
    lockOwner = 'none';
    setPhase(worker, 'done');
    return;
  }
  if (!dryRun && rootMid) {
    lastResult = 'error';
    lockOwner = 'none';
    setPhase(worker, 'done');
    return;
  }
  if (conflictOutcome) {
    lastResult = 'conflict';
    lockOwner = 'none';
    setPhase(worker, 'done');
    return;
  }
  if (dryRun) {
    lastResult = 'integrated';
    lockOwner = 'none';
    setPhase(worker, 'done');
    return;
  }
  if (!keepWorktree) worktreeExists = false;
  bumpMarks();
  everIntegrated = true;
  lastResult = 'integrated';
  lockOwner = 'none';
  setPhase(worker, 'done');
};

export const lockExclusiveAcrossCallers = () =>
  !(w1Phase === 'running' && w2Phase === 'running') &&
  (lockOwner === 'none'
    ? w1Phase !== 'running' && w2Phase !== 'running'
    : lockOwner === 'w1'
      ? w1Phase === 'running' && w2Phase !== 'running'
      : w2Phase === 'running' && w1Phase !== 'running');

export const readonlyNeverWorktreeIntegrated = () => lease !== 'readonly' || !everIntegrated;

/** Source `service.integrateWorkspace` guards `lease.integratedAt !== null`; an at-most-once guard requires <=1 mark. */
export const integrationMarkedAtMostOnce = () => marks <= 1;

export const marksRequirePresentLease = () => marks === 0 || lease !== 'none';

export const marksOnlyOnCleanRealIntegration = TLA.always(
  (before: { marks: number }) =>
    before.marks === marks ||
    (!lastDryRun && lastResult !== 'conflict' && lastResult !== 'error' && lease !== 'none'),
);

export const dryRunNeverMarks = TLA.always(
  (before: { marks: number; lastDryRun: boolean }) =>
    !(lastDryRun && !before.lastDryRun) || before.marks === marks,
);

export const conflictNeverMarks = TLA.always(
  (before: { marks: number }) => lastResult !== 'conflict' || before.marks === marks,
);

export const rootMidBlocksRealIntegration = () => lastResult !== 'integrated' || lastDryRun || !lastRootMid;

export const worktreeRemovedOnlyOnCleanOutcome = TLA.always(
  (before: { worktreeExists: boolean }) =>
    !(before.worktreeExists && !worktreeExists) ||
    (!lastDryRun &&
      !lastKeepWorktree &&
      (lastResult === 'discarded' || (lastResult === 'integrated' && !lastRootMid))),
);

export const readonlyMarksOnlyByDiscard = () =>
  lease !== 'readonly' ||
  marks === 0 ||
  lastResult === 'discarded' ||
  lastResult === 'none' ||
  lastResult === 'error';

/**
 * MODELED — mirrors the startup-failure and close cleanup of `openExecSession`
 * in `packages/exec/src/adapters/exec-session.ts`: one Effect scope owns the
 * optional staged MCP config (acquired first) and the child process (acquired
 * second); acquisition failures close the scope (removing staged secrets, never
 * stopping an unacquired process), and `close()` releases the process before
 * staged files and is idempotent. Complements `exec-session-close.tla.ts`
 * (which excludes startup failures). Production imports Effect/Node transports
 * TLA-ts cannot load.
 *
 * State: `phase`, `stagedAcquired`, `processAcquired`, `stagedRemoved`,
 * `processStopped`, `handleReturned`.
 * Bounds: one open attempt; optional staged config; success/failure at each
 * acquisition; one close.
 * No constraints or symmetry reductions.
 * Properties: ready implies the process was acquired and cleanup has not run;
 * failed startup leaves no acquired resource behind, never stops an unacquired
 * process, and removes staged config; closed session stopped its process and
 * removed staged config; handles only from ready/closed; terminal failed/closed
 * states never reopen; step rules cover every transition.
 * Exclusions: actual staged file paths/contents, child stop escalation, real
 * spawn failure timing, send/control behavior (`exec-session.tla.ts`), Effect
 * runtime internals.
 */
import { TLA } from 'tla-ts';

type Phase = 'idle' | 'config_acquired' | 'process_acquiring' | 'ready' | 'failed' | 'closed';

let phase: Phase = 'idle';
let stagedAcquired = false;
let processAcquired = false;
let stagedRemoved = false;
let processStopped = false;
let handleReturned = false;

export const stageConfigSucceeds = () => {
  if (phase !== 'idle' || stagedAcquired) return;
  stagedAcquired = true;
  phase = 'config_acquired';
};

export const stageConfigFails = () => {
  if (phase !== 'idle') return;
  phase = 'failed';
};

export const startWithoutStaging = () => {
  if (phase !== 'idle') return;
  phase = 'process_acquiring';
};

export const spawnProcessSucceeds = () => {
  if ((phase !== 'config_acquired' && phase !== 'process_acquiring') || processAcquired) return;
  processAcquired = true;
  phase = 'ready';
};

export const spawnProcessFails = () => {
  if ((phase !== 'config_acquired' && phase !== 'process_acquiring') || processAcquired) return;
  if (stagedAcquired) stagedRemoved = true;
  phase = 'failed';
};

export const closeReady = () => {
  if (phase !== 'ready') return;
  processStopped = true;
  if (stagedAcquired) stagedRemoved = true;
  phase = 'closed';
};

export const returnSession = () => {
  if (phase !== 'ready') return;
  handleReturned = true;
};

export const readyHasOnlyLiveResources = () =>
  phase !== 'ready' || (processAcquired && !processStopped && (!stagedAcquired || !stagedRemoved));

export const failedStartupLeavesNoResources = () =>
  phase !== 'failed' || ((!processAcquired || processStopped) && (!stagedAcquired || stagedRemoved));

export const failedStartupNeverStopsUnacquiredProcess = () =>
  phase !== 'failed' || !processStopped || processAcquired;

export const closedSessionCleanedEverything = () =>
  phase !== 'closed' || (processAcquired && processStopped && (!stagedAcquired || stagedRemoved));

export const handleOnlyAfterReady = () => !handleReturned || phase === 'ready' || phase === 'closed';

export const processStopRequiresAcquisition = () => !processStopped || processAcquired;
export const stagedRemoveRequiresAcquisition = () => !stagedRemoved || stagedAcquired;

export const failedOrClosedNeverReopens = TLA.always((before: { phase: Phase }) =>
  before.phase !== 'failed' && before.phase !== 'closed' ? true : phase === before.phase,
);

export const cleanupFlagsMonotonic = TLA.always(
  (before: { stagedRemoved: boolean; processStopped: boolean }) =>
    (!before.stagedRemoved || stagedRemoved) && (!before.processStopped || processStopped),
);

export const phaseStepRules = TLA.always((before: { phase: Phase }) => {
  if (before.phase === 'idle') {
    return (
      phase === 'idle' || phase === 'config_acquired' || phase === 'process_acquiring' || phase === 'failed'
    );
  }
  if (before.phase === 'config_acquired') {
    return phase === 'config_acquired' || phase === 'ready' || phase === 'failed';
  }
  if (before.phase === 'process_acquiring')
    return phase === 'process_acquiring' || phase === 'ready' || phase === 'failed';
  if (before.phase === 'ready') return phase === 'ready' || phase === 'closed';
  return phase === before.phase;
});

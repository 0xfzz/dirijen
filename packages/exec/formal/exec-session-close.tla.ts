/**
 * MODELED — mirrors the close path of `openExecSession` in
 * `packages/exec/src/adapters/exec-session.ts`: one Effect scope owns the
 * staged MCP config (acquired first) and the child process (acquired second);
 * `close()` awaits `Scope.close(scope, Exit.void)`, which runs each finalizer
 * once in reverse acquisition order (process stop, then staged secret removal).
 * Calling close again is a no-op on already-released resources. Production
 * imports Effect/Node transports that TLA-ts cannot load.
 *
 * State: `closeCalls`, `closing`, `closed`, `processStops`, `stagedRemoves`.
 * Bounds: two close calls; one release per resource.
 * No constraints or symmetry reductions.
 * Exclusions: staged config file contents/paths, child stop escalation,
 * startup-failure cleanup before both resources are acquired, concurrent
 * operations after close, Effect runtime internals.
 */
import { TLA } from 'tla-ts';

type Counter = 0 | 1 | 2;

let closeCalls: Counter = 0;
let closing = false;
let closed = false;
let processStops: Counter = 0;
let stagedRemoves: Counter = 0;

export const closeSession = () => {
  if (closeCalls >= 2) return;
  closeCalls += 1;
  if (!closed && !closing) closing = true;
};

export const stopChildProcess = () => {
  if (!closing || processStops !== 0) return;
  processStops = 1;
};

export const removeStagedConfig = () => {
  if (!closing || processStops === 0 || stagedRemoves !== 0) return;
  stagedRemoves = 1;
  closing = false;
  closed = true;
};

export const finalizersRunAtMostOncePerResource = () => processStops <= 1 && stagedRemoves <= 1;

export const reverseAcquisitionReleaseOrder = () => stagedRemoves === 0 || processStops === 1;

export const closedOnlyAfterBothResourcesRelease = () =>
  !closed || (!closing && processStops === 1 && stagedRemoves === 1);

export const closingRequiresACloseCall = () => !closing || closeCalls >= 1;

export const repeatedCloseNeverStartsNewCleanup = () => {
  if (closeCalls !== 2) return true;
  return processStops <= 1 && stagedRemoves <= 1;
};

export const closeStepRules = TLA.always(
  (before: {
    closeCalls: Counter;
    closing: boolean;
    closed: boolean;
    processStops: Counter;
    stagedRemoves: Counter;
  }) => {
    if (closeCalls > before.closeCalls) {
      return processStops === before.processStops && stagedRemoves === before.stagedRemoves;
    }
    if (processStops > before.processStops) {
      return processStops === 1 && before.processStops === 0 && closing;
    }
    if (stagedRemoves > before.stagedRemoves) {
      return (
        stagedRemoves === 1 && before.stagedRemoves === 0 && before.processStops === 1 && closed && !closing
      );
    }
    return true;
  },
);

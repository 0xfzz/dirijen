/**
 * MODELED — mirrors the Pi session bootstrap in
 * `packages/adapter-pi/src/pi-session.ts` (`openPiSession` facade) and
 * `packages/adapter-pi/src/pi-session-setup.ts` (launch argv/commands): spawn,
 * mandatory `get_state`, best-effort catalog requests (`get_available_models`,
 * `get_available_thinking_levels`, `get_commands`), session-id validation, and
 * failure cleanup (`rpc.close`). The module imports `@dirijen/harness-kit` /
 * Effect-backed transport whose Node built-ins TLA-ts cannot load, so the
 * lifecycle is mirrored here.
 *
 * The model distinguishes the synchronous transport EOF/exit latch
 * (`transportOpen`, read via `rpc.isOpen()`) from the asynchronous child-exit
 * promise (`exitPromise`): stdout EOF can reject catalog requests before
 * `child.exited` settles, so checking only the promise was insufficient.
 *
 * State: `phase`, `transportOpen`, `exitPromise`, `sessionId`, `resumeMode`,
 * `closeCalls`, `handleReturned`, `extrasFailed`.
 * Bounds: one bootstrap process, one mandatory reply, optional catalog
 * failures, exit before/after get_state, exit-promise resolves before/after
 * finish, new vs resume launch.
 * No constraints or symmetry reductions.
 * Properties: ready implies the transport is open, the exit promise has not
 * settled, a session id was returned and no cleanup ran; every failed bootstrap
 * closed the RPC child and never returned a handle; handles are only returned
 * from ready; optional catalog failures alone never block an otherwise healthy
 * open; transport EOF/exit during catalog fetch cannot produce a ready session
 * even while the exit promise is still pending (the seeded defect this model
 * guards: swallowing `.catch(() => ({}))` rejections would return a dead
 * handle); resume mode is stable after dispatch; step rules cover transitions.
 * Exclusions: real spawn/JSONL I/O, exact error codes/text, resume-error
 * classification, event handlers attached after open (`session-exit.tla.ts`),
 * model/effort switching.
 */
import { TLA } from 'tla-ts';

type Phase = 'spawned' | 'awaiting_state' | 'fetching_caps' | 'ready' | 'failed';
type Reason = 'ok' | 'missing_session_id' | 'rpc_error';

let phase: Phase = 'spawned';
let transportOpen = true;
let exitPromise = false;
let sessionId: 'none' | 'present' = 'none';
let resumeMode: 'new' | 'resume' = 'new';
let closeCalls: 0 | 1 = 0;
let handleReturned = false;
let extrasFailed = false;

const failAndCleanup = (): void => {
  phase = 'failed';
  closeCalls = 1;
  handleReturned = false;
  sessionId = 'none';
};

export const chooseLaunch = (mode: 'new' | 'resume') => {
  if (phase !== 'spawned' || closeCalls > 0) return;
  resumeMode = mode;
};

export const dispatchGetState = () => {
  if (phase !== 'spawned' || closeCalls > 0) return;
  if (!transportOpen) {
    failAndCleanup();
    return;
  }
  phase = 'awaiting_state';
};

export const getStateReplies = (reason: Reason) => {
  if (phase !== 'awaiting_state' || !transportOpen) return;
  if (reason !== 'ok') {
    failAndCleanup();
    return;
  }
  sessionId = 'present';
  extrasFailed = false;
  phase = 'fetching_caps';
};

export const extrasRequestFails = (which: 'models' | 'levels' | 'commands') => {
  if (phase !== 'fetching_caps' || !transportOpen) return;
  if (which === 'models' || which === 'levels' || which === 'commands') extrasFailed = true;
};

export const extrasFinish = () => {
  if (phase !== 'fetching_caps') return;
  if (!transportOpen || exitPromise || sessionId !== 'present') {
    failAndCleanup();
    return;
  }
  phase = 'ready';
};

export const transportEnds = () => {
  if (!transportOpen || phase === 'ready' || phase === 'failed') return;
  transportOpen = false;
  if (phase === 'awaiting_state' || phase === 'spawned') {
    // Pending/next get_state rejects through the transport, and the
    // `openPiSession` catch closes the RPC child and rethrows.
    failAndCleanup();
  }
  // In `fetching_caps` the catalog promises reject and are swallowed by their
  // `.catch`; `extrasFinish` must still observe the closed transport.
};

export const exitPromiseSettles = () => {
  if (transportOpen || exitPromise) return;
  exitPromise = true;
};

export const returnHandle = () => {
  if (phase !== 'ready' || closeCalls > 0) return;
  handleReturned = true;
};

export const readyIsHealthy = () =>
  phase !== 'ready' || (transportOpen && !exitPromise && sessionId === 'present' && closeCalls === 0);

export const failedBootstrapWasCleaned = () =>
  phase !== 'failed' || (closeCalls >= 1 && !handleReturned && sessionId === 'none');

export const handleOnlyReturnedFromReady = () => !handleReturned || (phase === 'ready' && closeCalls === 0);

export const readyNeverAfterTransportEnd = () => phase !== 'ready' || (transportOpen && !exitPromise);

export const optionalCatalogFailuresDoNotFailOpen = () =>
  phase !== 'failed' || !transportOpen || !extrasFailed;

export const resumeModeOnlyChangesBeforeDispatch = TLA.always(
  (before: { phase: Phase; resumeMode: 'new' | 'resume' }) => {
    if (before.phase === 'spawned' && phase === 'spawned') return true;
    return resumeMode === before.resumeMode;
  },
);

export const transportNeverReopens = TLA.always(
  (before: { transportOpen: boolean }) => before.transportOpen || !transportOpen,
);

export const exitPromiseNeverClears = TLA.always(
  (before: { exitPromise: boolean }) => !before.exitPromise || exitPromise,
);

export const phaseStepRules = TLA.always(
  (before: {
    phase: Phase;
    transportOpen: boolean;
    exitPromise: boolean;
    sessionId: 'none' | 'present';
    closeCalls: 0 | 1;
  }) => {
    if (before.phase === 'spawned') {
      if (phase === 'awaiting_state') return transportOpen && before.transportOpen && closeCalls === 0;
      if (phase === 'failed') return closeCalls === 1;
      return phase === 'spawned';
    }
    if (before.phase === 'awaiting_state') {
      if (phase === 'fetching_caps')
        return before.transportOpen && transportOpen && sessionId === 'present' && closeCalls === 0;
      if (phase === 'failed') return closeCalls === 1;
      return phase === 'awaiting_state';
    }
    if (before.phase === 'fetching_caps') {
      if (phase === 'ready')
        return before.transportOpen && transportOpen && !exitPromise && sessionId === 'present';
      if (phase === 'failed') return closeCalls === 1;
      if (phase === 'fetching_caps') return closeCalls === 0;
      return false;
    }
    if (before.phase === 'ready') {
      return (
        phase === 'ready' &&
        transportOpen === before.transportOpen &&
        exitPromise === before.exitPromise &&
        closeCalls === 0
      );
    }
    return phase === 'failed' && closeCalls === 1;
  },
);

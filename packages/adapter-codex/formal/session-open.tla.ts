/**
 * MODELED — mirrors the Codex app-server bootstrap in
 * `packages/adapter-codex/src/app-server-session.ts` (`connect`,
 * `startOrResumeThread`, `openThread` wiring order): spawn, `initialize`,
 * one lifecycle request (`thread/fork` wins over `thread/resume`, else
 * `thread/start`), thread-id validation, and cleanup (`rpc.close`) on every
 * failure or process exit during the handshake. The module imports `@dirijen/exec`
 * whose Node built-ins TLA-ts cannot load, so the lifecycle is mirrored here.
 *
 * State: `phase`, `processAlive`, `launchMode`, `threadMethod`, `threadId`,
 * `closeCalls`, `handleReturned`, `lastFailure`.
 * Bounds: one bootstrap process; launch modes new/resume/fork/fork+resume;
 * initialize and thread replies ok/error/missing-id; exit at any pre-ready phase.
 * No constraints or symmetry reductions.
 * Properties: ready implies process alive, a thread id present, a lifecycle
 * method chosen and no cleanup; every failed bootstrap closed the RPC child and
 * never returned a handle; thread request always has a valid method; fork wins
 * over resume for a combined launch; handles only returned from ready; failed
 * states never reopen; step rules cover phase transitions.
 * Exclusions: real RPC/JSONL I/O, exact error codes/messages, resume-error
 * classification mapping (only its resume-only prerequisite is modeled),
 * post-open session behavior/exit (`app-server-exit.tla.ts`,
 * `app-server-session.tla.ts`), short-lived list/models/quota connects.
 */
import { TLA } from 'tla-ts';

type Phase = 'spawned' | 'initializing' | 'thread_request' | 'ready' | 'failed';
type LaunchMode = 'new' | 'resume' | 'fork' | 'fork+resume';
type ThreadMethod = 'none' | 'start' | 'resume' | 'fork';
type Reply = 'ok' | 'error' | 'missing_id';
type Failure = 'none' | 'init_error' | 'thread_error' | 'missing_thread_id' | 'exit' | 'spawn_request';

let phase: Phase = 'spawned';
let processAlive = true;
let launchMode: LaunchMode = 'new';
let threadMethod: ThreadMethod = 'none';
let threadId: 'none' | 'present' = 'none';
let closeCalls: 0 | 1 = 0;
let handleReturned = false;
let lastFailure: Failure = 'none';

const methodForLaunch = (mode: LaunchMode): ThreadMethod => {
  if (mode === 'fork' || mode === 'fork+resume') return 'fork';
  if (mode === 'resume') return 'resume';
  return 'start';
};

const failAndCleanup = (failure: Failure): void => {
  phase = 'failed';
  closeCalls = 1;
  handleReturned = false;
  threadId = 'none';
  lastFailure = failure;
};

export const chooseLaunch = (mode: LaunchMode) => {
  if (phase !== 'spawned' || closeCalls > 0) return;
  launchMode = mode;
};

export const requestInitialize = () => {
  if (phase !== 'spawned' || closeCalls > 0) return;
  if (!processAlive) {
    failAndCleanup('spawn_request');
    return;
  }
  phase = 'initializing';
};

export const initializeReply = (reply: Reply) => {
  if (phase !== 'initializing' || !processAlive) return;
  if (reply !== 'ok') {
    failAndCleanup('init_error');
    return;
  }
  threadMethod = methodForLaunch(launchMode);
  phase = 'thread_request';
};

export const threadReply = (reply: Reply) => {
  if (phase !== 'thread_request' || !processAlive) return;
  if (reply === 'ok') {
    threadId = 'present';
    phase = 'ready';
    return;
  }
  failAndCleanup(reply === 'missing_id' ? 'missing_thread_id' : 'thread_error');
};

export const processExits = () => {
  if (!processAlive || phase === 'ready' || phase === 'failed') return;
  processAlive = false;
  if (phase === 'spawned') {
    failAndCleanup('exit');
    return;
  }
  failAndCleanup('exit');
};

export const returnHandle = () => {
  if (phase !== 'ready' || closeCalls > 0) return;
  handleReturned = true;
};

export const readyIsHealthy = () =>
  phase !== 'ready' ||
  (processAlive && threadId === 'present' && threadMethod !== 'none' && closeCalls === 0);

export const failedBootstrapWasCleaned = () =>
  phase !== 'failed' || (closeCalls >= 1 && !handleReturned && threadId === 'none');

export const handleOnlyReturnedFromReady = () => !handleReturned || (phase === 'ready' && closeCalls === 0);

export const threadRequestHasMethod = () => phase !== 'thread_request' || threadMethod !== 'none';

export const forkWinsOverResume = () =>
  threadMethod !== 'fork' || launchMode === 'fork' || launchMode === 'fork+resume';

export const methodMatchesLaunch = () =>
  threadMethod === 'none' || threadMethod === methodForLaunch(launchMode);

export const readyNeverAfterProcessExit = () => phase !== 'ready' || processAlive;

export const failureRecordedOnlyAfterLeavingReadyPath = () =>
  phase === 'spawned' ||
  phase === 'initializing' ||
  phase === 'thread_request' ||
  phase === 'ready' ||
  lastFailure !== 'none';

export const phaseStepRules = TLA.always(
  (before: { phase: Phase; processAlive: boolean; threadId: 'none' | 'present'; closeCalls: 0 | 1 }) => {
    if (before.phase === 'spawned') {
      if (phase === 'initializing') return processAlive && before.processAlive && closeCalls === 0;
      if (phase === 'failed') return closeCalls === 1;
      return phase === 'spawned' && closeCalls === 0;
    }
    if (before.phase === 'initializing') {
      if (phase === 'thread_request') return before.processAlive && processAlive && closeCalls === 0;
      if (phase === 'failed') return closeCalls === 1;
      return phase === 'initializing' && closeCalls === 0;
    }
    if (before.phase === 'thread_request') {
      if (phase === 'ready')
        return before.processAlive && processAlive && threadId === 'present' && closeCalls === 0;
      if (phase === 'failed') return closeCalls === 1;
      return phase === 'thread_request' && closeCalls === 0;
    }
    if (before.phase === 'ready') {
      return phase === 'ready' && processAlive === before.processAlive && closeCalls === 0;
    }
    return phase === 'failed' && closeCalls === 1;
  },
);

export const failedNeverReopens = TLA.always(
  (before: { phase: Phase }) => before.phase !== 'failed' || phase === 'failed',
);

/**
 * MODELED — mirrors the child-process lifecycle rules in
 * `packages/platform/src/ctx/process.ts` (`spawnChild`): own process group on
 * POSIX, lazy `exited` promise settlement (-1 on error/signal/missing code),
 * abort/host-exit listeners, idempotent `stop()` (SIGTERM, wait for exit or
 * grace timer, always SIGKILL the tree, warn only on grace timeout), and
 * dead-pipe-safe `write`/`end`. The module imports under TLA-ts, but calling
 * `spawnChild` reads host `process.env`/`process.platform`/`process.kill` and
 * spawns via `node:child_process`, which TLA-ts cannot run, so the rules are
 * abstracted as guarded actions.
 *
 * State: `platform`, `spawned`, `pidPresent`, `signalKind`, `abortFired`,
 * `done`, `exitKinds`, `stopping`, `stopFinished`, `graceElapsed`, `timedOut`,
 * `sigtermAttempts`, `stopKills`, `hostKills`, `warningLogged`,
 * `hostExitListener`, `hostExitFired`, `stdinKind`, `lastWrite`, `endCalled`.
 * Bounds: one child; signal kind none/pre-aborted/live; process group posix vs
 * win32; exit zero/nonzero/signal/error; at most one stop sequence and one
 * host-exit event.
 * No constraints or symmetry reductions.
 * Exclusions: real process spawning/stdio pipes, `kill(-pid)` throw fallback
 * mechanics (attempts are modeled as effect-free and swallowed), exact
 * SIGTERM grace timer millisecond value, EPIPE 'error' listener registration,
 * Node process exit hook internals, return value of stream backpressure writes
 * beyond alive vs dead-pipe guards.
 */
type Platform = 'posix' | 'win32';
type SignalKind = 'none' | 'pre_aborted' | 'live';
type ExitKind = 'pending' | 'zero' | 'nonzero' | 'signal' | 'error';
type StdinKind = 'alive' | 'absent' | 'destroyed' | 'unwritable' | 'throws';

let platform: Platform = 'posix';
let spawned = false;
let group = true;
let pidPresent = true;
let signalKind: SignalKind = 'none';
let abortFired = false;
let done = false;
let exitKind: ExitKind = 'pending';
let stopping = false;
let stopFinished = false;
let graceElapsed = false;
let timedOut = false;
let sigtermAttempts = 0;
let stopKills = 0;
let hostKills = 0;
let warningLogged = false;
let hostExitListener = false;
let hostExitFired = false;
let stdinKind: StdinKind = 'alive';
let lastWrite = false;
let writeAttempted = false;
let endCalled = false;

/** `signalTree`: a signal is attempted only when the child has a pid. */
const attemptSignal = (signal: 'SIGTERM' | 'SIGKILL', fromStop: boolean): void => {
  if (!pidPresent) return;
  if (signal === 'SIGTERM') sigtermAttempts += 1;
  else if (fromStop) stopKills += 1;
  else hostKills += 1;
};

const beginStop = (): void => {
  if (stopping) return;
  stopping = true;
  // signalTree('SIGTERM') then race exited vs killGrace timer.
  attemptSignal('SIGTERM', true);
};

export const choosePlatform = (next: Platform) => {
  if (spawned) return;
  platform = next;
  group = next !== 'win32';
};

export const spawnChild = (pid: boolean, signal: SignalKind, stdin: StdinKind) => {
  if (spawned) return;
  spawned = true;
  pidPresent = pid;
  signalKind = signal;
  stdinKind = stdin;
  hostExitListener = true;
  // Source registers host exit hook and abort listener; a pre-aborted signal
  // calls stop() immediately after construction.
  if (signal === 'pre_aborted') {
    abortFired = true;
    beginStop();
  }
};

export const abortSignal = () => {
  if (!spawned || signalKind !== 'live' || abortFired || stopping) return;
  abortFired = true;
  beginStop();
};

export const callStop = () => {
  if (!spawned || stopping) return;
  beginStop();
};

/** Child emits 'close' with (code, signal) or 'error'. First settlement wins. */
export const childClosed = (kind: 'zero' | 'nonzero' | 'signal' | 'error') => {
  if (!spawned || done) return;
  done = true;
  exitKind = kind;
  hostExitListener = false;
};

export const graceTimerFires = () => {
  if (!spawned || !stopping || done || graceElapsed || stopFinished) return;
  graceElapsed = true;
  timedOut = true;
};

export const completeStop = () => {
  if (!spawned || !stopping || stopFinished) return;
  if (!done && !graceElapsed) return;
  stopFinished = true;
  // Even if the leader exited, grandchildren may linger in the group.
  attemptSignal('SIGKILL', true);
  if (timedOut) warningLogged = true;
};

export const hostProcessExit = () => {
  if (!spawned || !hostExitListener || hostExitFired) return;
  hostExitFired = true;
  if (!done) attemptSignal('SIGKILL', false);
};

export const writeStdin = () => {
  // write(): false when no stdin / destroyed / not writable; exceptions become false.
  if (!spawned || writeAttempted) return;
  writeAttempted = true;
  lastWrite = stdinKind === 'alive';
};

export const endStdin = () => {
  if (!spawned || endCalled) return;
  endCalled = true;
};

export const noSignalBeforeSpawn = () =>
  spawned || (sigtermAttempts === 0 && stopKills === 0 && hostKills === 0 && !stopping);

export const spawnHappensAtMostOnce = (before: { spawned: boolean }) => !before.spawned || spawned;

export const groupMatchesPlatform = () => group === (platform !== 'win32');

export const stopIsIdempotent = () => sigtermAttempts <= 1 && stopKills <= 1 && hostKills <= 1;

export const stopAlwaysKillsTreeAfterRace = () =>
  !stopFinished || !pidPresent || (stopKills === 1 && sigtermAttempts === 1);

export const stopKillRequiresTermGrace = () => stopKills === 0 || sigtermAttempts === 1;

export const graceTimerOnlyWhileWaiting = () => !graceElapsed || (stopping && timedOut);

export const timeoutWarnOnlyOnGraceExpiry = () => warningLogged === (stopFinished && timedOut);

export const hostExitKillsOnlyAfterSpawn = () => hostKills === 0 || (hostExitFired && spawned && pidPresent);

export const childExitClearsHostListener = () => !done || !hostExitListener;

export const hostExitRemovedAfterExitEntries = () => !spawned || done === false || hostExitListener === false;

export const abortTriggersStop = () => {
  if (!abortFired) return true;
  return stopping || signalKind === 'none';
};

export const preAbortedSpawnsStopping = () =>
  !(spawned && signalKind === 'pre_aborted') || (stopping && sigtermAttempts === (pidPresent ? 1 : 0));

export const writeAcceptsOnlyLiveStdin = () => !writeAttempted || lastWrite === (stdinKind === 'alive');

export const childSettlesOnce = (before: { done: boolean; exitKind: ExitKind }) =>
  !before.done || (done && exitKind === before.exitKind);

export const stopFinishedRequiresEvidence = () => !stopFinished || done || graceElapsed;

export const endOnlyRecordsAfterSpawn = () => !endCalled || spawned;

export const exitKindOnlyTerminalAfterDone = () => !done || exitKind !== 'pending';

/**
 * MODELED — mirrors the turn hold deadline and `waitForEvent` timer lifecycle
 * in `packages/acp/src/transport/turn.ts`. That module imports
 * `@dirijen/harness-kit`/Effect and uses real timers, which TLA-ts cannot
 * load, so the deadline and timer rules are modeled over abstract units.
 *
 * State: `phase` (idle -> holding -> waiting -> woken/timed_out ->
 * holding/expired -> done, plus abort), `now`, `hasSettled`, `settledAt`,
 * `holdDeadline`, `waitDeadline`, `liveTimers`, `timerStatus`, `wakeCount`,
 * `workClosed`, `noticeEmitted`.
 * Bounds: clock starts at 0 and can advance to 4 normalized units; prompt
 * settles after at most 1 unit; hold ceiling 3 units; task-poll interval 1
 * unit; at most 2 held-event wakes before the deadline; at most 1 live timer.
 * No constraints or symmetry reductions.
 * Properties: the hold deadline is anchored once at `settledAt + ceiling` and
 * never moves/resets across re-entered waits or clock ticks; every waiting
 * phase has exactly one armed timer and the deadline is never in the past;
 * queue wake clears and cancels the timer before re-entry; the timer fires
 * only at/after its deadline and never leaves a live timer; expiry happens
 * only at/after the hold deadline with no timer armed, closes work and emits
 * the notice; abort clears any live timer and never emits the notice; terminal
 * states never reopen; clock never goes backward.
 * Exclusions: real `setTimeout`/`AbortSignal` mechanics, queue event payloads,
 * tail-quiet waits, multiple/heterogeneous lifetimes, wake inference, process
 * exit, RPC/Effect scheduling, exact millisecond constants.
 *
 * @covers packages/acp/src/transport/turn.ts
 */
import { TLA } from 'tla-ts';

type Phase = 'idle' | 'holding' | 'waiting' | 'woken' | 'timed_out' | 'expired' | 'aborted' | 'done';
type TimerStatus = 'none' | 'armed' | 'cleared' | 'fired';

const HOLD_UNITS = 3;
const POLL_UNITS = 1;
const MAX_SETTLE_UNITS = 1;
const MAX_WAKES = 2;

let phase: Phase = 'idle';
let now = 0;
let hasSettled = false;
let settledAt = 0;
let holdDeadline = 0;
let waitDeadline = 0;
let liveTimers: 0 | 1 = 0;
let timerStatus: TimerStatus = 'none';
let wakeCount = 0;
let workClosed = false;
let noticeEmitted = false;

/** Advance the injected clock one unit, never past a live timer's deadline. */
export const advanceClock = () => {
  if (phase === 'idle') {
    if (now < MAX_SETTLE_UNITS) now += 1;
    return;
  }
  if (phase === 'waiting') {
    if (now < waitDeadline) now += 1;
    return;
  }
  if (phase === 'holding' || phase === 'woken' || phase === 'timed_out') {
    if (now < holdDeadline) now += 1;
  }
};

/** `settledAt ??= timing.now(); deadline = settledAt + ceiling`. */
export const promptSettles = () => {
  if (phase !== 'idle') return;
  hasSettled = true;
  settledAt = now;
  holdDeadline = now + HOLD_UNITS;
  phase = 'holding';
};

/** Enter a wait with one timer armed at `min(holdDeadline, now + pollMs)`. */
export const enterWait = () => {
  if (phase !== 'holding' || liveTimers !== 0 || !hasSettled || holdDeadline <= now) return;
  const pollAt = now + POLL_UNITS;
  waitDeadline = Math.min(pollAt, holdDeadline);
  liveTimers = 1;
  timerStatus = 'armed';
  phase = 'waiting';
};

/** A held event wakes the queue wait before its timer fires; clear that timer. */
export const queueWakes = () => {
  if (phase !== 'waiting' || liveTimers !== 1 || wakeCount >= MAX_WAKES) return;
  liveTimers = 0;
  timerStatus = 'cleared';
  wakeCount += 1;
  phase = 'woken';
};

/** The armed timer fires once the clock reaches its deadline. */
export const timerFires = () => {
  if (phase !== 'waiting' || liveTimers !== 1 || now < waitDeadline) return;
  liveTimers = 0;
  timerStatus = 'fired';
  phase = 'timed_out';
};

/** Re-evaluate the hold after a wake/timer: still open before the same deadline. */
export const returnToHold = () => {
  if ((phase !== 'woken' && phase !== 'timed_out') || now >= holdDeadline) return;
  phase = 'holding';
};

/** Ceiling expiry after the deadline: close open work, notice, complete. */
export const expireHold = () => {
  if (phase !== 'holding' && phase !== 'woken' && phase !== 'timed_out') return;
  if (!hasSettled || now < holdDeadline || liveTimers !== 0) return;
  phase = 'expired';
  workClosed = true;
  noticeEmitted = true;
};

/** Finish the turn after the ceiling notice, as `streamPromptTurn` breaks. */
export const completeTurn = () => {
  if (phase !== 'expired') return;
  phase = 'done';
};

/** Caller abort during a hold/wait: clears the timer and cancels open work. */
export const abortTurn = () => {
  if (phase !== 'holding' && phase !== 'waiting' && phase !== 'woken' && phase !== 'timed_out') return;
  if (liveTimers === 1) {
    liveTimers = 0;
    timerStatus = 'cleared';
  }
  workClosed = true;
  phase = 'aborted';
};

export const atMostOneLiveTimer = () => liveTimers >= 0 && liveTimers <= 1;

/** A timer is armed exactly while a wait is active. */
export const armedTimerIffWaiting = () =>
  (liveTimers === 1) === (phase === 'waiting' && timerStatus === 'armed');

export const armedTimerImpliesWaiting = () =>
  timerStatus !== 'armed' || (phase === 'waiting' && liveTimers === 1);

export const holdDeadlineAnchoredToSettle = () => !hasSettled || holdDeadline === settledAt + HOLD_UNITS;

export const waitDeadlineWithinHold = () => !hasSettled || waitDeadline <= holdDeadline;

export const waitingDeadlineNotPast = () => phase !== 'waiting' || now <= waitDeadline;

export const expiredOnlyAtDeadline = () =>
  (phase !== 'expired' && phase !== 'done') || (now >= holdDeadline && liveTimers === 0);

export const expiryClosesAndNotices = () =>
  (phase !== 'expired' && phase !== 'done') || (workClosed && noticeEmitted);

export const abortClearsTimerAndCloses = () =>
  phase !== 'aborted' || (liveTimers === 0 && workClosed && !noticeEmitted);

export const closedOnlyWhenTerminal = () =>
  !workClosed || phase === 'expired' || phase === 'done' || phase === 'aborted';

export const noticeOnlyOnExpiry = () => !noticeEmitted || phase === 'expired' || phase === 'done';

/** A queue wake or timer fire never leaves its timer installed. */
export const resolvedWaitHasNoTimer = () => (phase !== 'woken' && phase !== 'timed_out') || liveTimers === 0;

export const clockNeverGoesBackward = TLA.always((before: { now: number }) => now >= before.now);

export const holdDeadlineNeverResets = TLA.always(
  (before: { hasSettled: boolean; settledAt: number; holdDeadline: number }) =>
    !before.hasSettled || (settledAt === before.settledAt && holdDeadline === before.holdDeadline),
);

export const terminalNeverReopens = TLA.always(
  (before: { phase: Phase }) =>
    (before.phase !== 'aborted' && before.phase !== 'done') || phase === before.phase,
);

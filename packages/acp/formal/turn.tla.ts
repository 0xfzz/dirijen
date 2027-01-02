/**
 * MODELED — mirrors the turn-hold lifecycle in
 * `packages/acp/src/transport/turn.ts` (`streamPromptTurn`,
 * `closeOpenLifetimes`, `turnEndEvents`, `processEnded`,
 * `trackSubagent`, `trackTask`). That module depends on live child processes,
 * Effect and `@dirijen/harness-kit`, which TLA-ts cannot load, so the hold,
 * cancellation and completion rules are abstracted here.
 *
 * State: `subagent`, `task` (lifetime slots), `reply`, `exited`, `held`,
 * `turnState`, `stopReason`, `noticeEmitted`.
 * Bounds: one subagent and one background task tracked; hold clock 0..3 in
 * normalized units with subagent ceiling 1 and background-task ceiling 3
 * (`SUBAGENT_HOLD_MS` 10 min vs `BACKGROUND_TASK_HOLD_MS` 30 min). Reply
 * settles ok or error; exit is boolean.
 * No constraints or symmetry reductions.
 * Exclusions: queue wake order, marker-less wake inference (`awaitingWake`,
 * `inferredForWake`, `text.delta`), tail-quiet durations (abstracted to one
 * quiet-tail step), actual millisecond constants, `taskLiveness` PID polling,
 * RPC pending rejection, transcript rendering.
 */
import { TLA } from 'tla-ts';

type Lifetime = 'none' | 'open' | 'ok' | 'cancelled';
type Reply = 'pending' | 'ok' | 'error';
type TurnState = 'running' | 'completed' | 'failed' | 'aborted';
type StopReason = 'none' | 'end_turn' | 'error';

const SUBAGENT_HOLD_UNITS = 1;
const BACKGROUND_TASK_HOLD_UNITS = 3;

let subagent: Lifetime = 'none';
let task: Lifetime = 'none';
let reply: Reply = 'pending';
let exited = false;
let held: number = 0;
let turnState: TurnState = 'running';
let stopReason: StopReason = 'none';
let noticeEmitted = false;

const hasOpenWork = (): boolean => subagent === 'open' || task === 'open';

const ceilingForOpenWork = (): number => {
  const subagentCeiling = subagent === 'open' ? SUBAGENT_HOLD_UNITS : 0;
  const taskCeiling = task === 'open' ? BACKGROUND_TASK_HOLD_UNITS : 0;
  return Math.max(subagentCeiling, taskCeiling);
};

/** `closeOpenLifetimes`: forget every open lifetime and report it cancelled. */
const closeOpenLifetimes = (): void => {
  if (subagent === 'open') subagent = 'cancelled';
  if (task === 'open') task = 'cancelled';
};

/** `turnEndEvents` / `processEnded`: a reply error is a failed turn, never clean. */
const completeFromReply = (): void => {
  if (reply === 'ok') {
    turnState = 'completed';
    stopReason = 'end_turn';
  } else {
    turnState = 'failed';
    stopReason = 'error';
  }
};

export const startSubagent = () => {
  if (turnState !== 'running' || subagent !== 'none') return;
  subagent = 'open';
};

export const finishSubagent = () => {
  if (turnState !== 'running' || subagent !== 'open') return;
  subagent = 'ok';
};

export const startTask = () => {
  if (turnState !== 'running' || task !== 'none') return;
  task = 'open';
};

export const finishTask = () => {
  if (turnState !== 'running' || task !== 'open') return;
  task = 'ok';
};

export const promptReply = (kind: 'ok' | 'error') => {
  if (turnState !== 'running' || reply !== 'pending') return;
  reply = kind;
};

export const advanceHoldClock = () => {
  if (turnState !== 'running' || reply === 'pending' || exited || !hasOpenWork()) return;
  if (held >= ceilingForOpenWork()) return;
  held += 1;
};

export const ceilingExpires = () => {
  if (turnState !== 'running' || reply === 'pending' || exited || !hasOpenWork()) return;
  if (held < ceilingForOpenWork()) return;
  closeOpenLifetimes();
  noticeEmitted = true;
  completeFromReply();
};

export const tailQuietElapses = () => {
  if (turnState !== 'running' || reply === 'pending' || exited || hasOpenWork()) return;
  completeFromReply();
};

export const exitProcess = () => {
  if (turnState !== 'running' || exited) return;
  exited = true;
  closeOpenLifetimes();
  if (reply === 'ok') {
    turnState = 'completed';
    stopReason = 'end_turn';
  } else {
    turnState = 'failed';
    stopReason = 'error';
  }
};

export const abortTurn = () => {
  if (turnState !== 'running') return;
  closeOpenLifetimes();
  turnState = 'aborted';
  stopReason = 'none';
};

export const terminalClosesEveryOpenLifetime = () =>
  turnState === 'running' || (subagent !== 'open' && task !== 'open');

export const openLifetimeImpliesRunning = () =>
  (subagent !== 'open' && task !== 'open') || turnState === 'running';

export const abortedNeverCompletes = () => turnState !== 'aborted' || stopReason === 'none';

export const completedCarriesEndTurn = () => turnState !== 'completed' || stopReason === 'end_turn';

export const failedCarriesError = () => turnState !== 'failed' || stopReason === 'error';

export const runningCarriesNoStopReason = () => turnState !== 'running' || stopReason === 'none';

export const completedRequiresOkReply = () => turnState !== 'completed' || reply === 'ok';

export const failedRequiresErrorOrExit = () => turnState !== 'failed' || reply === 'error' || exited;

export const terminalWhileReplyPendingNeedsExitOrAbort = () =>
  turnState === 'running' || reply !== 'pending' || exited || turnState === 'aborted';

export const noticeOnlyFromCeiling = () =>
  !noticeEmitted ||
  (!hasOpenWork() &&
    stopReason !== 'none' &&
    ((reply === 'ok' && turnState === 'completed') || (reply === 'error' && turnState === 'failed')));

export const noticeNeverWhileRunning = () => turnState !== 'running' || !noticeEmitted;

export const holdClockBounded = () => held >= 0 && held <= BACKGROUND_TASK_HOLD_UNITS;

export const promptReplySettlesOnce = TLA.always(
  (before: { reply: Reply }) => before.reply === 'pending' || reply === before.reply,
);

export const holdClockNeverDecreases = TLA.always((before: { held: number }) => held >= before.held);

export const terminalTurnNeverReopens = TLA.always(
  (before: { turnState: TurnState; stopReason: StopReason }) =>
    before.turnState === 'running' || (turnState === before.turnState && stopReason === before.stopReason),
);

export const closedLifetimeNeverReopens = TLA.always((before: { subagent: Lifetime; task: Lifetime }) => {
  const subDone = before.subagent === 'ok' || before.subagent === 'cancelled';
  const taskDone = before.task === 'ok' || before.task === 'cancelled';
  if (subDone && subagent !== before.subagent) return false;
  if (taskDone && task !== before.task) return false;
  return true;
});

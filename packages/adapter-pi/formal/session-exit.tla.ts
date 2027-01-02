/**
 * MODELED — mirrors the `rpc.exited` handler and active-turn ordering in
 * `packages/adapter-pi/src/pi-session.ts` (`send`'s activeTurn lifecycle),
 * `pi-event-channel.ts` (active/idle queue failure), and `pi-turn-state.ts`
 * (`markExited`/`markActiveTurnSettled`): `rpc.exited.then` pushes fatal error
 * + `turn.completed`, then fails the queue. Transport/Effect imports block
 * direct loading, so the exit timing is abstracted here. Complements
 * `session-open.tla.ts` (bootstrap exits).
 *
 * State: `activePhase` (`idle|prompt_pending|streaming`), `exited`,
 * `exitHadActiveTurn`, `queueFailed`, `queueState`, `lastNext`, `sendOutcome`.
 * Bounds: one in-flight turn, two buffered exit events, literal phases/outcomes.
 * No constraints or symmetry reductions.
 * Properties: exit always fails the queue; queue state exists only after exit;
 * idle exit buffers no turn events; active exit buffers fatal error then
 * `turn.completed` in that order and queue rejection only after both drain; a
 * prompt pending when the process exits is rejected (and cannot become a clean
 * turn); a streaming turn ended by exit cannot be reported clean; handled
 * commands only complete clean without exit.
 * Exclusions: real queue mechanics, per-event Pi record mapping
 * (`events.tla.ts`), attention/UI requests, abort, concurrent sends, exact
 * error text, close-before-exit.
 */
import { TLA } from 'tla-ts';

type ActivePhase = 'idle' | 'prompt_pending' | 'streaming';
type QueueState = 'open' | 'idle_failed' | 'fatal_error_pending' | 'turn_completed_pending' | 'exited_empty';
type NextResult = 'none' | 'fatal_error' | 'turn_completed' | 'queue_error';
type SendOutcome =
  | 'none'
  | 'handled_end_turn'
  | 'streamed_clean'
  | 'error_from_exit'
  | 'prompt_error'
  | 'prompt_rejected_by_exit';

let activePhase: ActivePhase = 'idle';
let exited = false;
let exitHadActiveTurn = false;
let queueFailed = false;
let queueState: QueueState = 'open';
let lastNext: NextResult = 'none';
let sendOutcome: SendOutcome = 'none';

const isActive = (phase: ActivePhase): boolean => phase === 'prompt_pending' || phase === 'streaming';

export const beginSend = () => {
  if (exited || activePhase !== 'idle' || queueState !== 'open') return;
  activePhase = 'prompt_pending';
  sendOutcome = 'none';
};

export const promptAccepted = () => {
  if (exited || activePhase !== 'prompt_pending') return;
  activePhase = 'streaming';
};

export const promptHandled = () => {
  if (exited || activePhase !== 'prompt_pending') return;
  activePhase = 'idle';
  sendOutcome = 'handled_end_turn';
};

export const promptRejected = () => {
  if (exited || activePhase !== 'prompt_pending') return;
  activePhase = 'idle';
  sendOutcome = 'prompt_error';
};

export const promptRejectedByExit = () => {
  if (!exited || activePhase !== 'prompt_pending') return;
  activePhase = 'idle';
  sendOutcome = 'prompt_rejected_by_exit';
};

export const streamCompletesCleanly = () => {
  if (exited || activePhase !== 'streaming' || queueState !== 'open') return;
  activePhase = 'idle';
  sendOutcome = 'streamed_clean';
};

export const processExits = () => {
  if (exited) return;
  exited = true;
  exitHadActiveTurn = isActive(activePhase);
  queueFailed = true;
  queueState = exitHadActiveTurn ? 'fatal_error_pending' : 'idle_failed';
  sendOutcome = 'none';
};

export const deliverNextEvent = () => {
  if (!exited) return;
  if (queueState === 'fatal_error_pending') {
    queueState = 'turn_completed_pending';
    lastNext = 'fatal_error';
    return;
  }
  if (queueState === 'turn_completed_pending') {
    queueState = 'exited_empty';
    lastNext = 'turn_completed';
  }
};

export const nextSeesQueueFailure = () => {
  if (!exited || !queueFailed) return;
  if (queueState === 'idle_failed' || queueState === 'exited_empty') {
    lastNext = 'queue_error';
  }
};

export const streamConsumesExitEnd = () => {
  if (activePhase !== 'streaming' || !exited || lastNext !== 'turn_completed') return;
  if (queueState !== 'exited_empty') return;
  activePhase = 'idle';
  sendOutcome = 'error_from_exit';
};

export const exitFailsQueue = () => exited === queueFailed;

export const queueStateOnlyExistsAfterExit = () => queueState === 'open' || exited;

export const idleExitFailsWithNoTurnEvents = () =>
  !exited || exitHadActiveTurn || queueState === 'idle_failed';

export const activeExitBuffersTwoTurnEventsInOrder = () => {
  if (!exited || !exitHadActiveTurn) return true;
  if (lastNext === 'none') return queueState === 'fatal_error_pending';
  if (lastNext === 'fatal_error') return queueState === 'turn_completed_pending';
  if (lastNext === 'turn_completed') return queueState === 'exited_empty';
  return lastNext === 'queue_error' && queueState === 'exited_empty';
};

export const queueErrorOnlyAfterBufferedEventsDrain = () => {
  if (lastNext !== 'queue_error') return true;
  if (!exited || !queueFailed) return false;
  if (exitHadActiveTurn) return queueState === 'exited_empty';
  return queueState === 'idle_failed';
};

export const promptExitCannotLookClean = () =>
  sendOutcome !== 'prompt_rejected_by_exit' || (exited && activePhase === 'idle');

export const streamingExitCannotLookClean = () => sendOutcome !== 'streamed_clean' || !exited;

export const handledEndTurnNeverAfterExit = () => sendOutcome !== 'handled_end_turn' || !exited;

export const errorExitOutcomeRequiresDrainedCompleted = () =>
  sendOutcome !== 'error_from_exit' ||
  (exited && (lastNext === 'turn_completed' || lastNext === 'queue_error') && queueState === 'exited_empty');

export const exitStepRules = TLA.always(
  (before: {
    activePhase: ActivePhase;
    exited: boolean;
    exitHadActiveTurn: boolean;
    queueFailed: boolean;
    queueState: QueueState;
    lastNext: NextResult;
  }) => {
    if (!before.exited && exited) {
      const wasActive = isActive(before.activePhase);
      if (queueFailed !== true || exitHadActiveTurn !== wasActive) return false;
      return queueState === (wasActive ? 'fatal_error_pending' : 'idle_failed');
    }
    if (!before.exited) return queueState === 'open' && lastNext === 'none' && !queueFailed;
    if (!exited || !queueFailed) return false;
    if (before.queueState === 'open') return false;
    if (before.queueState === 'fatal_error_pending') {
      if (queueState === 'fatal_error_pending') return lastNext === before.lastNext;
      return queueState === 'turn_completed_pending' && lastNext === 'fatal_error';
    }
    if (before.queueState === 'turn_completed_pending') {
      if (queueState === 'turn_completed_pending') return lastNext === before.lastNext;
      return queueState === 'exited_empty' && lastNext === 'turn_completed';
    }
    if (before.queueState === 'idle_failed') {
      return queueState === 'idle_failed' && (lastNext === 'none' || lastNext === 'queue_error');
    }
    return queueState === 'exited_empty' && (lastNext === before.lastNext || lastNext === 'queue_error');
  },
);

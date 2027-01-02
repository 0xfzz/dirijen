/**
 * MODELED — mirrors the `rpc.exited` cleanup in
 * `packages/adapter-codex/src/app-server-session.ts` (`openThread`'s
 * `rpc.exited.then` handler and its queue): when the server exits during an
 * active turn it buffers a fatal error then `turn.completed`, then fails the
 * queue; an idle exit fails the queue with no turn events, so an idle waiter
 * (compaction between turns) rejects immediately while buffered turn events
 * drain before failure. Production imports the RPC transport via
 * `@dirijen/exec`, whose Node built-ins TLA-ts cannot load.
 *
 * State: `turnActive`, `exited`, `exitHadActiveTurn`, `queueFailed`,
 * `queueState`, `lastNextResult`.
 * Bounds: queue states only the two buffered turn events and empty/failure.
 * No constraints or symmetry reductions.
 * Exclusions: real queue buffering/rejection mechanics, concurrent sends,
 * `activeTurn` id and attention (app-server-session.tla.ts), close before exit,
 * RPC exit codes/message text.
 */
import { TLA } from 'tla-ts';

type QueueState = 'open' | 'idle_failed' | 'fatal_error_pending' | 'turn_completed_pending' | 'exited_empty';
type NextResult = 'none' | 'fatal_error' | 'turn_completed' | 'queue_error';

let turnActive = false;
let exited = false;
let exitHadActiveTurn = false;
let queueFailed = false;
let queueState: QueueState = 'open';
let lastNextResult: NextResult = 'none';

export const startTurn = () => {
  if (exited || turnActive) return;
  turnActive = true;
};

export const endTurn = () => {
  if (!turnActive) return;
  turnActive = false;
};

export const serverExits = () => {
  if (exited) return;
  exited = true;
  exitHadActiveTurn = turnActive;
  queueFailed = true;
  queueState = turnActive ? 'fatal_error_pending' : 'idle_failed';
};

export const deliverNextEvent = () => {
  if (!exited) return;
  if (queueState === 'fatal_error_pending') {
    queueState = 'turn_completed_pending';
    lastNextResult = 'fatal_error';
    return;
  }
  if (queueState === 'turn_completed_pending') {
    queueState = 'exited_empty';
    lastNextResult = 'turn_completed';
  }
};

export const nextSeesQueueFailure = () => {
  if (!exited || !queueFailed) return;
  if (queueState === 'idle_failed' || queueState === 'exited_empty') {
    lastNextResult = 'queue_error';
  }
};

export const exitFailsQueue = () => exited === queueFailed;

export const queueStateOnlyExistsAfterExit = () => queueState === 'open' || exited;

export const idleExitFailsWithNoTurnEvents = () =>
  !exited || exitHadActiveTurn || queueState === 'idle_failed';

export const activeExitHasTwoBufferedTurnEventsInOrder = () => {
  if (!exited || !exitHadActiveTurn) return true;
  return (
    (lastNextResult === 'fatal_error' && queueState === 'turn_completed_pending') ||
    (lastNextResult === 'turn_completed' && queueState === 'exited_empty') ||
    (lastNextResult === 'queue_error' && queueState === 'exited_empty') ||
    (lastNextResult === 'none' && queueState === 'fatal_error_pending')
  );
};

export const queueErrorOnlyAfterBufferedEventsDrain = () => {
  if (lastNextResult !== 'queue_error') return true;
  if (!exited || !queueFailed) return false;
  if (exitHadActiveTurn) return queueState === 'exited_empty';
  return queueState === 'idle_failed';
};

export const nextCallOnlyHappensAfterExit = () => lastNextResult === 'none' || exited;

export const exitStepRules = TLA.always(
  (before: {
    turnActive: boolean;
    exited: boolean;
    exitHadActiveTurn: boolean;
    queueFailed: boolean;
    queueState: QueueState;
    lastNextResult: NextResult;
  }) => {
    if (!before.exited && exited) {
      if (queueFailed !== true || exitHadActiveTurn !== before.turnActive) return false;
      if (before.turnActive) return queueState === 'fatal_error_pending';
      return queueState === 'idle_failed';
    }
    if (!before.exited) {
      return queueState === 'open' && lastNextResult === 'none';
    }
    if (before.turnActive !== turnActive && before.queueState === queueState) {
      return lastNextResult === before.lastNextResult;
    }
    if (before.queueState === 'fatal_error_pending') {
      if (queueState === 'fatal_error_pending') return lastNextResult === before.lastNextResult;
      if (queueState === 'turn_completed_pending') return lastNextResult === 'fatal_error';
      return false;
    }
    if (before.queueState === 'turn_completed_pending') {
      if (queueState === 'turn_completed_pending') return lastNextResult === before.lastNextResult;
      if (queueState === 'exited_empty') return lastNextResult === 'turn_completed';
      return false;
    }
    if (before.queueState === 'idle_failed') {
      return queueState === 'idle_failed' && (lastNextResult === 'none' || lastNextResult === 'queue_error');
    }
    return (
      queueState === 'exited_empty' &&
      (lastNextResult === before.lastNextResult || lastNextResult === 'queue_error')
    );
  },
);

/**
 * MODELED — mirrors the settle/timeout/attention/cancel-cascade rules in
 * `packages/coordination/src/watch.ts` (`finalizeSettlement`,
 * `scheduleImplicitSettle`, `armTimeout`, `pauseTimeout`, `resumeTimeout`,
 * `markFailed`, `recordReport`) and the relevant stream handlers in
 * `packages/coordination/src/watch/handlers.ts` (`turn.completed`,
 * `prompt.submitted`, `prompt.queued`, `prompt.dropped`, `error`, `permission.request`,
 * `attention.answered/expired`, `session.closed/deleted`). `watch.ts` and
 * `handlers.ts` now delegate every termination/settlement transaction to the
 * unified pipeline in `src/settlement.ts` (directly exercised by
 * `settlement.tla.ts`), while this model keeps the watch-level timer/attention
 * guards explicit. Direct import of `watch.ts` is blocked: it imports `ids.ts`
 * (`node:crypto`) and `effect`, and the module depends on Effect clocks/fibers,
 * the SQL store and the live runtime stream, so those rules are replicated
 * here; pure `participant-fsm.ts` predicates are imported directly below.
 *
 * State: `closed`, `pState`, `reportSource`, `autoSettle`, `isRoot`,
 * `askKind`, `queuedPrompts`, `childState`, `timeoutArmed`, `timeoutPaused`.
 * Actions: `configureRoot`/`configureAutoSettle` (bounded configuration
 * exploration from the pristine state), `closeWatch`, `armTimeout`,
 * `pauseTimeout`, `resumeTimeout(remaining)`, `timeoutFires`,
 * `promptQueued`, `promptSubmitted`, `promptDropped`, `turnCompleted`, `implicitSettle`,
 * `explicitReport(outcome)`, `askQuestion`, `attentionRequested`,
 * `attentionResolved(escalationsLeft, remainingTimeout)`, `streamError`,
 * `sessionClosed(kind)`, `childStarts`, `childSettles`.
 * Bounds: one participant plus at most one child (`none|active|terminal`);
 * pending-ask category is one of `none|question|escalation` (single ask
 * budget); queued prompt count 0..1; timer `none|armed|paused`; participant
 * states `running|waiting|blocked|completed|failed|cancelled` (queued is
 * covered by `spawn-queue.tla.ts`).
 * No constraints or symmetry reductions.
 * Stream subscription resilience is checked DIRECTLY against the pure
 * reconnect policy helpers in `packages/coordination/src/watch/contracts.ts`
 * (`watchReconnectDelayMs`, `nextWatchReconnectAttempt`,
 * `watchReconnectFilter`, `advanceWatchLastSeq`): exponential backoff is
 * bounded/monotonic/capped, attempt counters saturate, reconnect filters
 * resume from the last observed seq, and lag notices never advance the cursor
 * past missed events.
 * Exclusions: runtime session lookup (`starting/working/blocked` and
 * `pendingAttention` guards), `textBuffers`/`text.delta`, journal append and
 * parent-wake delivery, hooks `onSettled`, graph/recursion depth > 1 child,
 * boot/lag reconciliation (`reconcileOnBoot`, `runLagReconciliation`) replay
 * effects, `session.state`/`stream.lagged` event handlers, multiple
 * simultaneous pending asks, timer fiber/FiberMap lifecycle, Effect clock
 * sleeps/iterator cleanup, `sessionTokenCache`/authority revocation,
 * spawn/direct `prompt()` paths.
 */
import { TLA } from 'tla-ts';
import { canTransitionParticipant, isTerminalParticipantState } from '../src/participant/fsm.ts';
import type { ParticipantState } from '../src/types.ts';
import {
  advanceWatchLastSeq,
  DEFAULT_WATCH_LIMITS,
  nextWatchReconnectAttempt,
  watchReconnectDelayMs,
  watchReconnectFilter,
} from '../src/watch/contracts.ts';

type AutoSettle = 'on_turn_end' | 'explicit_only';
type ReportSource = 'none' | 'explicit_cli' | 'implicit_turn_end';
type AskKind = 'none' | 'question' | 'escalation';
type ChildState = 'none' | 'active' | 'terminal';
type ReportOutcome = 'succeeded' | 'failed' | 'blocked';
type CloseKind = 'closed' | 'deleted';
type RemainingTimeout = 'zero' | 'positive';
type EscalationsLeft = 'none' | 'other';

let closed = false;
let pState: ParticipantState = 'running';
let reportSource: ReportSource = 'none';
let autoSettle: AutoSettle = 'on_turn_end';
let isRoot = false;
let askKind: AskKind = 'none';
let queuedPrompts: 0 | 1 = 0;
let childState: ChildState = 'none';
let timeoutArmed = false;
let timeoutPaused = false;

const pristine = () =>
  !closed &&
  pState === 'running' &&
  reportSource === 'none' &&
  askKind === 'none' &&
  queuedPrompts === 0 &&
  childState === 'none' &&
  !timeoutArmed &&
  !timeoutPaused;

const terminal = () => isTerminalParticipantState(pState);
const activeChild = () => childState === 'active';
const clearTimers = (): void => {
  timeoutArmed = false;
  timeoutPaused = false;
};
const cascadeChild = (): void => {
  if (childState === 'active') childState = 'terminal';
};
const armModeledTimeout = (): void => {
  if (pState === 'blocked') {
    timeoutArmed = false;
    timeoutPaused = true;
    return;
  }
  timeoutArmed = true;
  timeoutPaused = false;
};
const markFailedModeled = (): boolean => {
  if (terminal()) return false;
  if (!canTransitionParticipant(pState, 'failed')) return false;
  pState = 'failed';
  askKind = 'none';
  clearTimers();
  cascadeChild();
  return true;
};

export const configureRoot = (root: boolean) => {
  if (!pristine()) return;
  isRoot = root;
};

export const configureAutoSettle = (settle: AutoSettle) => {
  if (!pristine()) return;
  autoSettle = settle;
};

export const closeWatch = () => {
  closed = true;
};

export const armTimeout = () => {
  if (closed) return;
  armModeledTimeout();
};

export const pauseTimeout = () => {
  if (closed) return;
  if (!timeoutArmed) return;
  timeoutArmed = false;
  timeoutPaused = true;
};

export const resumeTimeout = (remaining: RemainingTimeout) => {
  if (closed) return;
  if (!timeoutPaused) return;
  timeoutPaused = false;
  if (terminal() || pState === 'blocked') return;
  if (remaining === 'zero') {
    markFailedModeled();
    return;
  }
  armModeledTimeout();
};

export const timeoutFires = () => {
  if (closed) return;
  if (!timeoutArmed) return;
  timeoutArmed = false;
  if (terminal()) return;
  if (pState === 'blocked') return;
  markFailedModeled();
};

export const promptQueued = () => {
  if (closed) return;
  if (terminal()) return;
  if (queuedPrompts >= 1) return;
  queuedPrompts = 1;
};

export const promptSubmitted = () => {
  if (closed) return;
  if (queuedPrompts > 0) queuedPrompts = 0;
  if (terminal()) return;
  if (pState === 'waiting' || pState === 'blocked') pState = 'running';
  armModeledTimeout();
};

/** A queued prompt that will never run stops holding the implicit settle back. */
export const promptDropped = () => {
  if (closed) return;
  if (queuedPrompts > 0) queuedPrompts = 0;
};

export const turnCompleted = () => {
  if (closed) return;
  clearTimers();
  if (autoSettle === 'explicit_only' && askKind === 'none' && queuedPrompts === 0) {
    if (pState === 'running') pState = 'waiting';
  }
};

export const implicitSettle = () => {
  if (closed) return;
  if (terminal()) return;
  if (reportSource === 'explicit_cli') return;
  if (pState === 'blocked') return;
  if (askKind !== 'none') return;
  if (queuedPrompts > 0) return;
  if (isRoot || activeChild() || autoSettle === 'explicit_only') {
    if (pState === 'running') pState = 'waiting';
    return;
  }
  if (pState !== 'running' && pState !== 'waiting') return;
  clearTimers();
  pState = 'completed';
  reportSource = 'implicit_turn_end';
};

export const explicitReport = (outcome: ReportOutcome) => {
  if (closed) return;
  const nextState: ParticipantState =
    outcome === 'failed' ? 'failed' : outcome === 'blocked' ? 'blocked' : 'completed';
  if (!canTransitionParticipant(pState, nextState)) return;
  clearTimers();
  pState = nextState;
  reportSource = 'explicit_cli';
  if (nextState === 'failed') cascadeChild();
};

export const askQuestion = () => {
  if (closed) return;
  if (terminal()) return;
  if (askKind !== 'none') return;
  askKind = 'question';
};

export const attentionRequested = () => {
  if (closed) return;
  if (terminal()) return;
  if (askKind !== 'none') return;
  askKind = 'escalation';
  if (pState === 'running' || pState === 'waiting') pState = 'blocked';
  if (timeoutArmed) {
    timeoutArmed = false;
    timeoutPaused = true;
  }
};

export const attentionResolved = (escalationsLeft: EscalationsLeft, remainingTimeout: RemainingTimeout) => {
  if (closed) return;
  if (askKind !== 'escalation') return;
  if (escalationsLeft === 'other') return;
  askKind = 'none';
  if (pState !== 'blocked') return;
  pState = 'running';
  if (!timeoutPaused) return;
  timeoutPaused = false;
  if (remainingTimeout === 'zero') {
    markFailedModeled();
    return;
  }
  armModeledTimeout();
};

export const streamError = () => {
  if (closed) return;
  markFailedModeled();
};

export const sessionClosed = (kind: CloseKind) => {
  if (closed) return;
  if (isRoot) {
    if (pState === 'running' || pState === 'blocked') pState = 'waiting';
    return;
  }
  if (pState === 'running' || pState === 'blocked') {
    markFailedModeled();
    return;
  }
  if (kind === 'deleted' && pState === 'waiting') {
    clearTimers();
    askKind = 'none';
    pState = 'cancelled';
  }
};

export const childStarts = () => {
  if (closed) return;
  if (terminal()) return;
  if (childState !== 'none') return;
  childState = 'active';
};

export const childSettles = () => {
  if (closed) return;
  if (childState !== 'active') return;
  childState = 'terminal';
};

export const blockedNeverTransitionsToCompleted = TLA.always(
  (before: { pState: ParticipantState }) => before.pState !== 'blocked' || pState !== 'completed',
);

export const explicitReportSourceIsSticky = TLA.always(
  (before: { reportSource: ReportSource }) =>
    before.reportSource !== 'explicit_cli' || reportSource === 'explicit_cli',
);

export const implicitCompletionOnlyWhenAllowed = TLA.always(
  (before: {
    pState: ParticipantState;
    reportSource: ReportSource;
    autoSettle: AutoSettle;
    isRoot: boolean;
    askKind: AskKind;
    queuedPrompts: number;
    childState: ChildState;
  }) =>
    pState !== 'completed' ||
    reportSource !== 'implicit_turn_end' ||
    (before.reportSource !== 'explicit_cli' &&
      before.pState !== 'blocked' &&
      before.askKind === 'none' &&
      before.queuedPrompts === 0 &&
      before.childState !== 'active' &&
      !before.isRoot &&
      before.autoSettle !== 'explicit_only'),
);

export const failedParticipantHasNoActiveChild = () => pState !== 'failed' || childState !== 'active';

export const childCascadeOnFailure = TLA.always(
  (before: { pState: ParticipantState; childState: ChildState }) =>
    before.pState === 'failed' ||
    pState !== 'failed' ||
    before.childState !== 'active' ||
    childState !== 'active',
);

export const childTerminalIsSticky = TLA.always(
  (before: { childState: ChildState }) => before.childState !== 'terminal' || childState === 'terminal',
);

export const blockedParticipantHasNoArmedTimeout = () => pState !== 'blocked' || !timeoutArmed;

export const closedWatchFreezesState = TLA.always(
  (before: {
    closed: boolean;
    pState: ParticipantState;
    reportSource: ReportSource;
    askKind: AskKind;
    queuedPrompts: number;
    childState: ChildState;
    timeoutArmed: boolean;
    timeoutPaused: boolean;
  }) =>
    !before.closed ||
    (pState === before.pState &&
      reportSource === before.reportSource &&
      askKind === before.askKind &&
      queuedPrompts === before.queuedPrompts &&
      childState === before.childState &&
      timeoutArmed === before.timeoutArmed &&
      timeoutPaused === before.timeoutPaused),
);

export const terminalStateIsStable = TLA.always(
  (before: { pState: ParticipantState }) =>
    !isTerminalParticipantState(before.pState) || pState === before.pState,
);

export const implicitCompletedRespectsRootAndAutoSettle = () =>
  !(pState === 'completed' && reportSource === 'implicit_turn_end') ||
  (!isRoot && autoSettle !== 'explicit_only');

export const implicitCompletedHasNoPendingAskOrQueuedPrompt = () =>
  !(pState === 'completed' && reportSource === 'implicit_turn_end') ||
  (askKind === 'none' && queuedPrompts === 0 && childState !== 'active');

const RECONNECT_LIMITS = {
  reconnectInitialDelayMs: DEFAULT_WATCH_LIMITS.reconnectInitialDelayMs,
  reconnectMaxDelayMs: DEFAULT_WATCH_LIMITS.reconnectMaxDelayMs,
} as const;

export const reconnectBackoffIsBoundedAndMonotonic = () => {
  let previous = 0;
  let reachedCap = false;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const delay = watchReconnectDelayMs(attempt, RECONNECT_LIMITS);
    if (delay < previous || delay > RECONNECT_LIMITS.reconnectMaxDelayMs) return false;
    if (attempt === 0 && delay !== RECONNECT_LIMITS.reconnectInitialDelayMs) return false;
    if (delay === RECONNECT_LIMITS.reconnectMaxDelayMs) reachedCap = true;
    previous = delay;
    if (nextWatchReconnectAttempt(attempt) !== Math.min(attempt + 1, 30)) return false;
  }
  return reachedCap && nextWatchReconnectAttempt(30) === 30;
};

export const reconnectFilterResumesFromLastSeq = () => {
  if (watchReconnectFilter(null) !== undefined) return false;
  const filter = watchReconnectFilter(7);
  return filter !== undefined && filter.since === 7;
};

export const reconnectCursorAdvancesAndIgnoresLag = () => {
  let lastSeq: number | null = null;
  lastSeq = advanceWatchLastSeq(lastSeq, 2, false);
  if (lastSeq !== 2) return false;
  lastSeq = advanceWatchLastSeq(lastSeq, 5, false);
  if (lastSeq !== 5) return false;
  lastSeq = advanceWatchLastSeq(lastSeq, 3, false);
  if (lastSeq !== 5) return false;
  lastSeq = advanceWatchLastSeq(lastSeq, 99, true);
  return lastSeq === 5;
};

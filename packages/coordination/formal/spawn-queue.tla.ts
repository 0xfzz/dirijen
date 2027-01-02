/**
 * MODELED — mirrors the spawn/queue/slot-promotion rules in
 * `packages/coordination/src/participant/spawn.ts` (`createSpawn`) and
 * `packages/coordination/src/participant/operations.ts`
 * (`promoteNextQueued`, `assertWithinRunBudgets`). Direct import is blocked:
 * `spawn.ts` -> `authority.ts` and `operations.ts` -> `ids.ts` load
 * `node:crypto` (TLA-ts cannot load), `journal.ts` imports `effect`, and both
 * use a SQL store; the queue protocol is abstracted here. Pure FSM predicates
 * are imported directly from `participant-fsm.ts`.
 *
 * State: `w1State`/`w2State` (`absent | queued | running | waiting | blocked |
 * completed | failed | cancelled`), `w1Turns`/`w2Turns`, `w2DependsOnW1`,
 * `w2DepFailPolicy`, `lastPromote` (`none | ok | illegal_transition`).
 * Actions: `spawnImmediate`, `spawnDeferred`, `spawnDependent`, `finish`,
 * `promoteNextQueued`.
 * Bounds: one root coordinator fixed (`running`, never consumes a slot); two
 * worker slots; `maxConcurrent=1`; `maxParticipants=2`; worker 2 may depend on
 * worker 1 (single dependency direction); turns 0..2.
 * No constraints or symmetry reductions.
 * Exclusions: catalog resolution, workspace/dirijen session creation, lease
 * issuance/env sanitization, idempotency keys, run turn/deadline budgets,
 * parent/root validation beyond the modeled dependency root, journal/hook/
 * parent-wake emissions, queued-brief payload bytes, dispatch timers.
 */
import { TLA } from 'tla-ts';
import {
  canTransitionParticipant,
  isActiveSlotState,
  isTerminalParticipantState,
} from '../src/participant/fsm.ts';
import type { ParticipantState } from '../src/types.ts';

type Spot = 'absent' | ParticipantState;
type OnDepFailure = 'fail' | 'cancel' | 'run_anyway';
type TerminalState = 'completed' | 'failed' | 'cancelled';
type PromoteOutcome = 'none' | 'ok' | 'illegal_transition';

const MAX_CONCURRENT = 1;

let w1State: Spot = 'absent';
let w2State: Spot = 'absent';
let w1Turns = 0;
let w2Turns = 0;
let w2DependsOnW1 = false;
let w2DepFailPolicy: OnDepFailure = 'fail';
let lastPromote: PromoteOutcome = 'none';

const isActiveSpot = (state: Spot): boolean => state !== 'absent' && isActiveSlotState(state);
const isTerminalSpot = (state: Spot): boolean => state !== 'absent' && isTerminalParticipantState(state);

const spotOf = (id: 'w1' | 'w2'): Spot => (id === 'w1' ? w1State : w2State);
const turnsOf = (id: 'w1' | 'w2'): number => (id === 'w1' ? w1Turns : w2Turns);

const setSpot = (id: 'w1' | 'w2', next: Spot, turns?: number): void => {
  if (id === 'w1') {
    w1State = next;
    if (turns !== undefined) w1Turns = turns;
  } else {
    w2State = next;
    if (turns !== undefined) w2Turns = turns;
  }
};

const activeCount = () => (isActiveSpot(w1State) ? 1 : 0) + (isActiveSpot(w2State) ? 1 : 0);

export const spawnImmediate = (id: 'w1' | 'w2') => {
  if (spotOf(id) !== 'absent') return;
  lastPromote = 'none';
  if (id === 'w2') w2DependsOnW1 = false;
  const shouldQueue = activeCount() >= MAX_CONCURRENT;
  setSpot(id, shouldQueue ? 'queued' : 'running', shouldQueue ? 0 : 1);
};

export const spawnDeferred = (id: 'w1' | 'w2') => {
  if (spotOf(id) !== 'absent') return;
  lastPromote = 'none';
  if (id === 'w2') w2DependsOnW1 = false;
  setSpot(id, 'waiting', 0);
};

export const spawnDependent = (policy: OnDepFailure) => {
  if (w2State !== 'absent' || w1State === 'absent') return;
  lastPromote = 'none';
  if ((w1State === 'failed' || w1State === 'cancelled') && policy !== 'run_anyway') return;
  w2DependsOnW1 = true;
  w2DepFailPolicy = policy;
  const hasPendingDep = !isTerminalSpot(w1State);
  const shouldQueue = hasPendingDep || activeCount() >= MAX_CONCURRENT;
  setSpot('w2', shouldQueue ? 'queued' : 'running', shouldQueue ? 0 : 1);
};

export const finish = (id: 'w1' | 'w2', terminal: TerminalState) => {
  const current = spotOf(id);
  if (current === 'absent') return;
  if (!canTransitionParticipant(current, terminal)) return;
  lastPromote = 'none';
  setSpot(id, terminal);
  if (id === 'w2' && terminal !== 'completed') w2DependsOnW1 = false;
};

export const promoteNextQueued = () => {
  if (w2State === 'queued' && w2DependsOnW1 && (w1State === 'failed' || w1State === 'cancelled')) {
    if (w2DepFailPolicy !== 'run_anyway') {
      const target: TerminalState = w2DepFailPolicy === 'cancel' ? 'cancelled' : 'failed';
      if (!canTransitionParticipant('queued', target)) {
        lastPromote = 'illegal_transition';
        return;
      }
      setSpot('w2', target);
      w2DependsOnW1 = false;
      lastPromote = 'ok';
      return;
    }
  }

  let changed = false;
  for (const id of ['w1', 'w2'] as const) {
    if (spotOf(id) !== 'queued') continue;
    if (id === 'w2' && w2DependsOnW1 && !isTerminalSpot(w1State)) continue;
    if (activeCount() >= MAX_CONCURRENT) continue;
    if (!canTransitionParticipant('queued', 'running')) continue;
    setSpot(id, 'running', turnsOf(id) + 1);
    changed = true;
  }
  lastPromote = changed ? 'ok' : 'none';
};

export const activeSlotsBounded = () => activeCount() <= MAX_CONCURRENT;

export const rootCoordinatorNeverCounts = () => activeCount() <= 2;

export const queuedParticipantsHaveNoTurns = () =>
  (w1State !== 'queued' || w1Turns === 0) && (w2State !== 'queued' || w2Turns === 0);

export const waitingParticipantsHaveNoTurns = () =>
  (w1State !== 'waiting' || w1Turns === 0) && (w2State !== 'waiting' || w2Turns === 0);

export const runningParticipantsHaveOneTurn = () =>
  (w1State !== 'running' || w1Turns === 1) && (w2State !== 'running' || w2Turns === 1);

export const dependentRunsOnlyAfterDependencyTerminal = () =>
  !w2DependsOnW1 || w2State !== 'running' || isTerminalSpot(w1State);

/** Source `promoteNextQueued` tries queued -> failed when `onDepFailure` is default/fail, which the FSM table rejects. */
export const promotionNeverRequestsIllegalTransition = () => lastPromote !== 'illegal_transition';

export const cancelPolicyResolvesDependencyFailure = () =>
  lastPromote !== 'ok' ||
  !(w2DependsOnW1 && (w1State === 'failed' || w1State === 'cancelled') && w2DepFailPolicy === 'cancel') ||
  w2State === 'cancelled';

export const turnCountsNeverDecrease = TLA.always(
  (before: { w1Turns: number; w2Turns: number }) => w1Turns >= before.w1Turns && w2Turns >= before.w2Turns,
);

export const terminalParticipantsNeverBecomeQueuedAgain = TLA.always(
  (before: { w1State: Spot; w2State: Spot }) =>
    (!isTerminalSpot(before.w1State) || w1State !== 'queued') &&
    (!isTerminalSpot(before.w2State) || w2State !== 'queued'),
);

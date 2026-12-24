/**
 * DIRECT — exercises `packages/runtime/src/fsm.ts` and
 * `packages/runtime/src/sessions/session/turn-helpers.ts` (`endedState`).
 *
 * State: `state` (harness lifecycle state), `turnInFlight`.
 * Bounds: all 8 harness states; boolean turn flag; stopReason union; boolean
 * surviving-question flag. No constraints or symmetry reductions.
 * Exclusions: adapter process behavior, store/bus side effects.
 */
import {
  canTransition,
  PROMPTABLE_STATES,
  TERMINAL_STATES,
  type TRANSITIONS,
  transition,
} from '../src/fsm.ts';
import { endedState } from '../src/sessions/session/turn-helpers.ts';

type HarnessState = keyof typeof TRANSITIONS;

let state: HarnessState = 'idle';
let turnInFlight = false;

const move = (next: HarnessState, strict: boolean): void => {
  state = transition(state, next, { strict });
};

export const advance = (next: HarnessState) => {
  if (!canTransition(state, next)) return;
  move(next, true);
};

export const beginTurn = () => {
  if (turnInFlight) return;
  if (!PROMPTABLE_STATES.includes(state)) return;
  turnInFlight = true;
  move('working', true);
};

export const raiseBlockingQuestion = () => {
  if (!turnInFlight || state !== 'working') return;
  move('blocked', true);
};

export const settleTurn = (stopReason: 'end_turn' | 'cancelled' | 'error', hasSurvivingQuestion: boolean) => {
  if (!turnInFlight) return;
  const next = endedState(stopReason, hasSurvivingQuestion);
  if (!canTransition(state, next)) return;
  move(next, true);
  turnInFlight = false;
};

/** Mirrors `lifecycle.settleState`: lenient target application on turn end. */
export const settleTurnLenient = (
  stopReason: 'end_turn' | 'cancelled' | 'error',
  hasSurvivingQuestion: boolean,
) => {
  if (!turnInFlight) return;
  const next = endedState(stopReason, hasSurvivingQuestion);
  move(next, false);
  turnInFlight = false;
};

export const promptableMatchesTable = () =>
  PROMPTABLE_STATES.includes(state) === (state !== 'starting' && state !== 'working');

export const terminalAlwaysReachable = () =>
  TERMINAL_STATES.some((terminal) => canTransition(state, terminal));

/**
 * `settleTurnEnding` and `turn.ts` settle a `blocked` session to `idle` when no
 * question survives, and `settleState` applies it leniently. The strict FSM
 * table should therefore allow the same transition.
 */
export const blockedCanSettleToIdle = () =>
  state !== 'blocked' || canTransition(state, endedState('end_turn', false));

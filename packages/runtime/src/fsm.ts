/**
 * The table-driven lifecycle FSM (ch. 7 §8.2 pattern 5, ch. 9 §9.4).
 *
 * Transitions are **data**, not nested `if`s. An illegal transition throws in
 * dev and logs in prod — so a bug in an adapter shouts during development and
 * degrades quietly on a user's machine.
 */
import type { HarnessState } from '@dirijen/protocol';
import { InvalidStateError } from '@dirijen/protocol';

/**
 * Read as: "from `key`, you may go to any of these".
 *
 * Two invariants the property tests assert (ch. 8 §8.9):
 *   - `blocked` is reachable only from `working` (a question was asked) or
 *     `unknown` (a lost process being reclassified).
 *   - every terminal state is reachable from every non-terminal one, because a
 *     process can die at any moment and we must not refuse to record that.
 */
export const TRANSITIONS: Readonly<Record<HarnessState, readonly HarnessState[]>> = {
  starting: ['idle', 'errored', 'exited', 'cancelled', 'unknown'],
  idle: ['working', 'exited', 'errored', 'cancelled', 'unknown'],
  working: ['blocked', 'idle', 'cancelled', 'errored', 'exited', 'unknown'],
  blocked: ['idle', 'working', 'cancelled', 'errored', 'exited', 'unknown'],
  cancelled: ['idle', 'working', 'exited', 'errored', 'unknown'],
  exited: ['starting', 'idle', 'working', 'unknown'],
  errored: ['starting', 'idle', 'working', 'exited', 'unknown'],
  unknown: ['starting', 'idle', 'working', 'blocked', 'cancelled', 'exited', 'errored'],
};

/** States nothing should leave except by restarting. */
export const TERMINAL_STATES: readonly HarnessState[] = ['exited', 'errored'];

/** States in which a new prompt may be submitted. */
export const PROMPTABLE_STATES: readonly HarnessState[] = [
  'idle',
  // `blocked` is promptable only when no turn is running: a turn-ending ask
  // leaves the session blocked with a question outstanding, and the answer IS
  // the next turn. `prompt()` checks `running` to keep the mid-turn case illegal.
  'blocked',
  'cancelled',
  'exited',
  'errored',
  'unknown',
];

export const canTransition = (from: HarnessState, to: HarnessState): boolean =>
  from === to || TRANSITIONS[from].includes(to);

export interface TransitionOpts {
  /** Dev: throw. Prod: log and apply anyway (ch. 7 §8.2). */
  strict: boolean;
  onIllegal?: (message: string) => void;
}

export function transition(from: HarnessState, to: HarnessState, opts: TransitionOpts): HarnessState {
  if (canTransition(from, to)) return to;
  const message = `illegal lifecycle transition ${from} -> ${to}`;
  if (opts.strict) throw new InvalidStateError(from, to);
  opts.onIllegal?.(message);
  return to;
}

/**
 * Pure rule for when a person may adopt a run into a session. Kept free of I/O
 * so the same function drives `participants.adopt` and its formal model.
 */

export type AdoptRunState = 'active' | 'completed' | 'failed' | 'cancelled';

export type AdoptRefusal = 'run_not_active' | 'seat_occupied' | 'session_in_other_run' | 'session_missing';

export interface AdoptFacts {
  /** `null` when the run has no stored envelope (a virtual run counts as active). */
  readonly runState: AdoptRunState | null;
  /** The seat still has a live session. */
  readonly seatOccupied: boolean;
  /** Whether the target session already belongs to this seat, another run, or nothing. */
  readonly sessionBinding: 'none' | 'seat' | 'other';
  readonly sessionExists: boolean;
}

/** Why adopting is refused, or `null` when it is allowed. The first failing rule wins. */
export function adoptRefusal(facts: AdoptFacts): AdoptRefusal | null {
  if (facts.runState !== null && facts.runState !== 'active') return 'run_not_active';
  if (facts.seatOccupied) return 'seat_occupied';
  if (facts.sessionBinding === 'other') return 'session_in_other_run';
  if (!facts.sessionExists) return 'session_missing';
  return null;
}

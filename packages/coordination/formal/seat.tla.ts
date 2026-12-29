/**
 * DIRECT — exercises `packages/coordination/src/policy/seat.ts` (`adoptRefusal`).
 *
 * State: the coordinator seat (`attached` | `detached` | `closed`), whether the run is
 * active, mail held for the seat, and the probe facts for the adopt rule.
 * Bounds: 3 seat states; 2 held messages; 2 adoptions; 4 run states; 3 session bindings.
 * Exclusions: SQL storage, leases, real sessions, and the wake that delivers held mail.
 *
 * Properties: only a detached seat of an active run can be adopted; a turn error never
 * ends the seat; mail held while detached is delivered on adopt, never dropped; a closed
 * run is never adopted.
 */
import { type AdoptRunState, adoptRefusal } from '../src/policy/seat.ts';

type Seat = 'attached' | 'detached' | 'closed';
type Binding = 'none' | 'seat' | 'other';

let seat: Seat = 'attached';
let runState: AdoptRunState = 'active';
let held = 0;
let delivered = 0;
let adoptions = 0;
let adoptedIllegally = false;
let probeRun: AdoptRunState = 'active';
let probeBinding: Binding = 'none';
let probeSessionExists = true;

export const sessionDeleted = () => {
  if (seat === 'attached') seat = 'detached';
};

/** A coordinator turn error is a fact about one turn; the seat stays where it is. */
export const turnError = () => {
  /* the seat and the run are untouched */
};

export const mailArrives = () => {
  if (seat === 'detached') {
    if (held < 2) held += 1;
    return;
  }
  if (seat === 'attached' && delivered < 4) delivered += 1;
};

export const adopt = (binding: Binding, sessionExists: boolean) => {
  if (adoptions >= 2) return;
  const refusal = adoptRefusal({
    runState,
    seatOccupied: seat === 'attached',
    sessionBinding: binding,
    sessionExists,
  });
  if (refusal !== null) return;
  if (seat !== 'detached' || runState !== 'active') adoptedIllegally = true;
  seat = 'attached';
  adoptions += 1;
  delivered += held;
  held = 0;
};

export const closeRun = () => {
  runState = 'completed';
  seat = 'closed';
};

export const probeFacts = (run: AdoptRunState, binding: Binding, sessionExists: boolean) => {
  probeRun = run;
  probeBinding = binding;
  probeSessionExists = sessionExists;
};

export const adoptOnlyFromDetachedActive = () => !adoptedIllegally;

export const closedMatchesRun = () => (seat === 'closed') === (runState !== 'active');

export const heldMailOnlyWhileDetached = () => held === 0 || seat === 'detached' || seat === 'closed';

export const adoptionDeliversHeldMail = () => adoptions === 0 || seat !== 'attached' || held === 0;

/** Independent oracle: the rule refuses exactly when one of the four conditions fails. */
export const refusalMatchesOracle = () => {
  const refused = adoptRefusal({
    runState: probeRun,
    seatOccupied: false,
    sessionBinding: probeBinding,
    sessionExists: probeSessionExists,
  });
  const expectedAllowed = probeRun === 'active' && probeBinding !== 'other' && probeSessionExists;
  return (refused === null) === expectedAllowed;
};

export const occupiedSeatIsRefused = () =>
  adoptRefusal({ runState: 'active', seatOccupied: true, sessionBinding: 'none', sessionExists: true }) ===
  'seat_occupied';

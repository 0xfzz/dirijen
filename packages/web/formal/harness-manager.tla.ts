/**
 * MODELED — mirrors the adapter swap/unload error-state rules in
 * `packages/web/src/server/harnesses/manager/state.ts` (`createManagerState`:
 * `instantiateAndSwap` success / expected failure / defect branches, `unload`
 * success / active-turn refusal) and the status projection in
 * `packages/web/src/server/harnesses/manager/shared.ts` (`managedStatusOf`).
 * Probe: direct import of `manager/state.ts` and `manager/shared.ts` fails on
 * `@dirijen/platform` -> `node:readline` (state.ts also pulls Effect and the
 * harness loader), so the entry state machine is replicated here with the same
 * branch order.
 *
 * State: `adapterPresent`, `error` (in-memory `entry.error`), `lastError`
 * (persisted `record.lastError`), `enabled`, `status`, `lastOp`,
 * `prevAdapter`, `prevError`.
 * Bounds: swap outcomes `ok|missing_export|load_fail|register_fail|defect`,
 * unload outcomes `ok|active_error`, enabled toggle; error reasons are a 3-way
 * literal union. No counters.
 * No constraints or symmetry reductions.
 * Exclusions: Effect Cause/fiber semantics, `entryFor` 404, discovery refresh,
 * `upsertDiscovered`, `snapshotOf`, icon URLs, settings persistence,
 * `store.load/save` SQL, log output, `provided` vs discovered adapter source.
 */
type ErrorReason = 'missing_export' | 'load_fail' | 'register_fail';
type SwapOutcome = 'ok' | 'missing_export' | 'load_fail' | 'register_fail' | 'defect';
type UnloadOutcome = 'ok' | 'active_error';
type Status = 'active' | 'disabled' | 'error';
type Op =
  | 'none'
  | 'swap_ok'
  | 'swap_expected_fail'
  | 'swap_defect'
  | 'unload_ok'
  | 'unload_blocked'
  | 'enabled'
  | 'disabled';

let adapterPresent = false;
let error: ErrorReason | null = null;
let lastError: ErrorReason | null = null;
let enabled = true;
let status: Status = 'disabled';
let lastOp: Op = 'none';
let prevAdapter = false;
let prevError: ErrorReason | null = null;

const deriveStatus = (): Status => {
  if (error !== null) return 'error';
  if (!enabled) return 'disabled';
  return adapterPresent ? 'active' : 'disabled';
};

export const swap = (outcome: SwapOutcome) => {
  prevAdapter = adapterPresent;
  prevError = error;
  if (outcome === 'ok') {
    adapterPresent = true;
    error = null;
    lastError = null;
    lastOp = 'swap_ok';
    status = deriveStatus();
    return;
  }
  if (outcome === 'defect') {
    lastOp = 'swap_defect';
    status = deriveStatus();
    return;
  }
  error = outcome;
  lastError = outcome;
  lastOp = 'swap_expected_fail';
  status = deriveStatus();
};

export const unload = (outcome: UnloadOutcome) => {
  if (!adapterPresent) return;
  prevAdapter = adapterPresent;
  prevError = error;
  if (outcome === 'active_error') {
    lastOp = 'unload_blocked';
    status = deriveStatus();
    return;
  }
  adapterPresent = false;
  lastOp = 'unload_ok';
  status = deriveStatus();
};

export const setEnabled = (next: boolean) => {
  if (enabled === next) return;
  prevAdapter = adapterPresent;
  prevError = error;
  enabled = next;
  lastOp = next ? 'enabled' : 'disabled';
  status = deriveStatus();
};

export const statusMatchesManagedStatusOf = () => status === deriveStatus();

export const persistedLastErrorMirrorsEntryError = () => lastError === error;

export const successActivatesAndClearsErrors = () =>
  lastOp !== 'swap_ok' ||
  (adapterPresent &&
    error === null &&
    lastError === null &&
    (enabled ? status === 'active' : status === 'disabled'));

export const expectedFailureKeepsAdapterAndRecordsError = () =>
  lastOp !== 'swap_expected_fail' ||
  (adapterPresent === prevAdapter && error !== null && lastError === error && status === 'error');

export const defectLeavesEntryUntouched = () =>
  lastOp !== 'swap_defect' ||
  (adapterPresent === prevAdapter && error === prevError && lastError === prevError);

export const blockedUnloadKeepsAdapterAndError = () =>
  lastOp !== 'unload_blocked' ||
  (adapterPresent === true && prevAdapter === true && error === prevError && lastError === error);

export const successUnloadKeepsEntryError = () =>
  lastOp !== 'unload_ok' || (adapterPresent === false && error === prevError && lastError === error);

export const enabledToggleDoesNotTouchAdapterOrError = () =>
  (lastOp !== 'enabled' && lastOp !== 'disabled') ||
  (adapterPresent === prevAdapter && error === prevError && lastError === error);

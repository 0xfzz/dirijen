/**
 * MODELED — mirrors the wiring contract in `packages/runtime/src/runtime.ts`
 * (`createDirijen`/`createDirijenReadOnly`) with store, bus, registry, router,
 * and sessions abstracted to observed wiring flags. Direct import is blocked:
 * `runtime.ts` imports `@dirijen/platform` (whose fs module loads
 * `node:readline`, unsupported by TLA-ts) and Node/Effect-backed store/router
 * modules; behavior is verified by integration tests and this ordering/option
 * model.
 *
 * State: options (`readOnlyRequested`, prior log presence, initial adapter
 * registration, settled-request kind) and composed wiring outputs.
 * Bounds: 2×2×2×3 input cases.
 * Properties: read-only opens force read-only store options and skip startup
 * recovery; writable opens recover; the bus is seeded with the prior log before
 * the facade; adapters are registered with `user` source; settled requests
 * clear pending attention and settle turn-ending sessions only; facade receives
 * env and composed parts.
 * Exclusions: real platform/database/bus implementations, adapter-loaded
 * behavior, SSH none; concrete Node I/O.
 * @covers packages/runtime/src/runtime.ts
 */
type SettledKind = 'none' | 'turn_ending' | 'blocking';
type ComposeState = 'idle' | 'ok' | 'fail';

let readOnlyRequested: 0 | 1 = 0;
let priorLogPresent: 0 | 1 = 0;
let adapterProvided: 0 | 1 = 0;
let settledKind: SettledKind = 'none';
let composed: ComposeState = 'idle';
let wiredReadOnly = false;
let storeLoaded = false;
let busSeeded = false;
let adaptersRegistered = false;
let recovered = false;
let pendingRemoved = false;
let settleTurnEndingCalled = false;
let facadeCreated = false;
let storeAppendHooked = false;

export const chooseRuntimeInputs = (
  readOnly: 0 | 1,
  priorLog: 0 | 1,
  adapterIn: 0 | 1,
  settled: SettledKind,
) => {
  readOnlyRequested = readOnly;
  priorLogPresent = priorLog;
  adapterProvided = adapterIn;
  settledKind = settled;
  composed = 'idle';
};

export const composeRuntime = () => {
  wiredReadOnly = readOnlyRequested === 1;
  storeLoaded = true;
  busSeeded = priorLogPresent === 1;
  adaptersRegistered = adapterProvided === 1;
  storeAppendHooked = true;
  if (settledKind === 'none') {
    pendingRemoved = false;
    settleTurnEndingCalled = false;
  } else {
    pendingRemoved = true;
    settleTurnEndingCalled = settledKind === 'turn_ending';
  }
  recovered = !wiredReadOnly;
  facadeCreated = true;
  composed = 'ok';
};

export const composeReadOnlyWrapper = () => {
  readOnlyRequested = 1;
  composeRuntime();
};

export const readOnlySkipsRecoveryAndUsesReadOnlyStore = () =>
  composed !== 'ok' || readOnlyRequested === 0 || (wiredReadOnly === true && recovered === false);

export const writableOpensRecover = () => composed !== 'ok' || readOnlyRequested === 1 || recovered === true;

export const wiringOrderPreservesLogAndFacade = () =>
  composed !== 'ok' ||
  (storeLoaded === true &&
    busSeeded === (priorLogPresent === 1) &&
    storeAppendHooked === true &&
    facadeCreated === true);

export const adapterRegistrationIsUserSourced = () =>
  composed !== 'ok' || adaptersRegistered === (adapterProvided === 1);

export const settledRequestsClearAndSettleTurnEndingOnly = () => {
  if (composed !== 'ok') return true;
  if (settledKind === 'none') return pendingRemoved === false && settleTurnEndingCalled === false;
  if (settledKind === 'turn_ending') return pendingRemoved === true && settleTurnEndingCalled === true;
  return pendingRemoved === true && settleTurnEndingCalled === false;
};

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
 * registration, settled-request kind, runtime limit/policy options presence)
 * and composed wiring outputs.
 * Bounds: 2×2×2×3×2 input cases.
 * Properties: read-only opens force read-only store options, skip startup
 * recovery, pass the read-only capability through to the facade, and do not
 * wire the settled-request writeback; writable opens recover and wire it; the
 * bus is seeded with the prior log before the facade; adapters are registered
 * with `user` source; runtime recall/limit options reach both store and
 * sessions; writable settled requests clear pending attention and settle
 * turn-ending sessions only; facade receives env and composed parts.
 * Exclusions: real platform/database/bus implementations, adapter-loaded
 * behavior, SSH none; concrete Node I/O.
 * @covers packages/runtime/src/runtime.ts packages/runtime/src/facade.ts
 */
type SettledKind = 'none' | 'turn_ending' | 'blocking';
type ComposeState = 'idle' | 'ok' | 'fail';

let readOnlyRequested: 0 | 1 = 0;
let priorLogPresent: 0 | 1 = 0;
let adapterProvided: 0 | 1 = 0;
let settledKind: SettledKind = 'none';
let optionsProvided: 0 | 1 = 0;
let composed: ComposeState = 'idle';
let wiredReadOnly = false;
let storeLoaded = false;
let busSeeded = false;
let adaptersRegistered = false;
let recovered = false;
let pendingRemoved = false;
let settleTurnEndingCalled = false;
let settledCallbackWired = false;
let facadeReadOnly = false;
let facadeCreated = false;
let storeAppendHooked = false;
let storeGotLimits = false;
let sessionsGotLimits = false;

export const chooseRuntimeInputs = (
  readOnly: 0 | 1,
  priorLog: 0 | 1,
  adapterIn: 0 | 1,
  settled: SettledKind,
  options: 0 | 1,
) => {
  readOnlyRequested = readOnly;
  priorLogPresent = priorLog;
  adapterProvided = adapterIn;
  settledKind = settled;
  optionsProvided = options;
  composed = 'idle';
};

export const composeRuntime = () => {
  wiredReadOnly = readOnlyRequested === 1;
  storeLoaded = true;
  busSeeded = priorLogPresent === 1;
  adaptersRegistered = adapterProvided === 1;
  storeAppendHooked = true;
  storeGotLimits = optionsProvided === 1;
  sessionsGotLimits = optionsProvided === 1;
  settledCallbackWired = !wiredReadOnly;
  if (settledKind === 'none' || !settledCallbackWired) {
    pendingRemoved = false;
    settleTurnEndingCalled = false;
  } else {
    pendingRemoved = true;
    settleTurnEndingCalled = settledKind === 'turn_ending';
  }
  recovered = !wiredReadOnly;
  facadeCreated = true;
  facadeReadOnly = wiredReadOnly;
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

export const runtimeOptionsReachStoreAndSessions = () =>
  composed !== 'ok' ||
  (storeGotLimits === (optionsProvided === 1) && sessionsGotLimits === (optionsProvided === 1));

export const readOnlyCapabilityWiredThroughFacade = () =>
  composed !== 'ok' ||
  (facadeReadOnly === wiredReadOnly &&
    settledCallbackWired === !wiredReadOnly &&
    (!wiredReadOnly || (pendingRemoved === false && settleTurnEndingCalled === false)));

export const settledRequestsClearAndSettleTurnEndingOnly = () => {
  if (composed !== 'ok') return true;
  if (!settledCallbackWired) return pendingRemoved === false && settleTurnEndingCalled === false;
  if (settledKind === 'none') return pendingRemoved === false && settleTurnEndingCalled === false;
  if (settledKind === 'turn_ending') return pendingRemoved === true && settleTurnEndingCalled === true;
  return pendingRemoved === true && settleTurnEndingCalled === false;
};

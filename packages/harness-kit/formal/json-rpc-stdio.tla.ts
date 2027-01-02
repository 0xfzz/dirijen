/**
 * This harness-kit transport delegates pending/timeout/abort/close latches to
 * the shared `src/transport/json-rpc-registry.ts` primitive and spawn/PWD/env
 * framing to `src/transport/stdio-process.ts` (modeled by `stdio-process.tla.ts`).
 * Modeled — mirrors the pending-request cleanup rules in
 * `src/transport/json-rpc-registry.ts` used by
 * `startJsonRpcStdioTransport` (`request`, `resolvePending`, `rejectPending`,
 * `rejectAll`/`latchClosed`, `latchEnded`, the timeout/abort cleanup finalizer,
 * and the send failure cleanup). Direct import is blocked because
 * `@dirijen/platform` (its filesystem context) statically imports `node:readline`, which
 * TLA-ts cannot load, and the module also imports `effect` (over TLA-ts's
 * program-size limit) with async `Deferred`/`Fiber` lifetimes, so the registry
 * lifecycle is abstracted here.
 *
 * State: `closed`, `ended` (stdout EOF or child exit), two pending slots
 * `p1`/`p2` (keys `k1`/`k2`), `lastEvent`, `lastKey`, `lastResult`.
 * Bounds: two pending keys; keys `k1`/`k2` are unique among in-flight requests
 * (the ACP wrappers generate monotonic ids).
 * No constraints or symmetry reductions.
 * Exclusions: wire I/O, line framing (`readLfLines`), stdout/stderr reader
 * fibers, child stop/graceful-exit waiting, key reuse after cleanup, and
 * `createCoreCliRunner`.
 */
import { TLA } from 'tla-ts';

type Slot = 'k1' | 'k2';
type Key = Slot | 'none';
type LastEvent =
  | 'none'
  | 'request'
  | 'request_aborted'
  | 'request_send_failed'
  | 'request_closed'
  | 'request_ended'
  | 'resolve'
  | 'reject'
  | 'timeout'
  | 'abort'
  | 'close'
  | 'eof'
  | 'exit';
type LastResult = 'none' | 'hit' | 'miss';

let closed = false;
let ended = false;
let p1 = false;
let p2 = false;
let lastEvent: LastEvent = 'none';
let lastKey: Key = 'none';
let lastResult: LastResult = 'none';

const isPending = (key: Key): boolean => {
  if (key === 'k1') return p1;
  if (key === 'k2') return p2;
  return false;
};

const setPending = (key: Slot, value: boolean): void => {
  if (key === 'k1') p1 = value;
  else p2 = value;
};

const clearAllPending = (): void => {
  p1 = false;
  p2 = false;
};

export const request = (key: Slot) => {
  if (closed || ended || isPending(key)) return;
  setPending(key, true);
  lastEvent = 'request';
  lastKey = key;
  lastResult = 'none';
};

export const requestWithAbortedSignal = (key: Slot) => {
  if (closed || ended || isPending(key)) return;
  lastEvent = 'request_aborted';
  lastKey = key;
  lastResult = 'none';
};

export const requestWithSendFailure = (key: Slot) => {
  if (closed || ended || isPending(key)) return;
  lastEvent = 'request_send_failed';
  lastKey = key;
  lastResult = 'none';
};

export const requestAfterClose = (key: Slot) => {
  if (!closed) return;
  lastEvent = 'request_closed';
  lastKey = key;
  lastResult = 'none';
};

export const requestAfterEnd = (key: Slot) => {
  if (!ended || closed) return;
  lastEvent = 'request_ended';
  lastKey = key;
  lastResult = 'none';
};

export const resolvePending = (key: Slot) => {
  if (isPending(key)) {
    setPending(key, false);
    lastResult = 'hit';
  } else {
    lastResult = 'miss';
  }
  lastEvent = 'resolve';
  lastKey = key;
};

export const rejectPending = (key: Slot) => {
  if (isPending(key)) {
    setPending(key, false);
    lastResult = 'hit';
  } else {
    lastResult = 'miss';
  }
  lastEvent = 'reject';
  lastKey = key;
};

export const timeoutRequest = (key: Slot) => {
  if (!isPending(key)) return;
  setPending(key, false);
  lastEvent = 'timeout';
  lastKey = key;
  lastResult = 'hit';
};

export const abortRequest = (key: Slot) => {
  if (!isPending(key)) return;
  setPending(key, false);
  lastEvent = 'abort';
  lastKey = key;
  lastResult = 'hit';
};

export const stdoutEof = () => {
  if (ended) return;
  ended = true;
  clearAllPending();
  lastEvent = 'eof';
  lastKey = 'none';
  lastResult = 'none';
};

export const childExits = () => {
  if (ended) return;
  ended = true;
  clearAllPending();
  lastEvent = 'exit';
  lastKey = 'none';
  lastResult = 'none';
};

export const close = () => {
  if (closed) return;
  closed = true;
  clearAllPending();
  lastEvent = 'close';
  lastKey = 'none';
  lastResult = 'none';
};

export const closedMeansNoPending = () => !closed || (!p1 && !p2);

export const endedMeansNoPending = () => !ended || (!p1 && !p2);

export const pendingRequiresOpenTransport = () => !(p1 || p2) || (!closed && !ended);

export const requestSuccessLeavesPending = () =>
  lastEvent !== 'request' || (!closed && !ended && lastKey !== 'none' && isPending(lastKey));

export const rejectedRequestNeverLeavesPending = () => {
  if (
    lastEvent !== 'request_aborted' &&
    lastEvent !== 'request_send_failed' &&
    lastEvent !== 'request_closed' &&
    lastEvent !== 'request_ended'
  ) {
    return true;
  }
  return lastKey !== 'none' && !isPending(lastKey);
};

export const closedRequestRejected = () =>
  lastEvent !== 'request_closed' || (closed && lastKey !== 'none' && !isPending(lastKey));

export const endedRequestRejected = () =>
  lastEvent !== 'request_ended' || (ended && !closed && lastKey !== 'none' && !isPending(lastKey));

export const eofOrExitLatchesEnded = () => (lastEvent !== 'eof' && lastEvent !== 'exit') || ended;

export const settlementsClearTarget = () => {
  if (lastEvent !== 'resolve' && lastEvent !== 'reject' && lastEvent !== 'timeout' && lastEvent !== 'abort') {
    return true;
  }
  return lastKey !== 'none' && !isPending(lastKey);
};

export const timeoutAndAbortAreHits = () =>
  (lastEvent !== 'timeout' && lastEvent !== 'abort') || lastResult === 'hit';

export const resolveOutcomeClearsOnHit = () =>
  lastEvent !== 'resolve' || lastResult !== 'hit' || (lastKey !== 'none' && !isPending(lastKey));

export const rejectOutcomeClearsOnHit = () =>
  lastEvent !== 'reject' || lastResult !== 'hit' || (lastKey !== 'none' && !isPending(lastKey));

export const closeClearsEveryPendingKey = () =>
  lastEvent !== 'close' || (closed && !p1 && !p2 && lastKey === 'none');

export const eofClearsEveryPendingKey = () =>
  lastEvent !== 'eof' || (ended && !p1 && !p2 && lastKey === 'none');

export const endedNeverClears = TLA.always((before: { ended: boolean }) => !before.ended || ended);

export const closedNeverReopens = TLA.always((before: { closed: boolean }) => !before.closed || closed);

export const pendingCountNeverGrowsAfterClose = TLA.always((before: { p1: boolean; p2: boolean }) => {
  if (!closed && !ended) return true;
  const beforeCount = (before.p1 ? 1 : 0) + (before.p2 ? 1 : 0);
  const afterCount = (p1 ? 1 : 0) + (p2 ? 1 : 0);
  return afterCount <= beforeCount;
});

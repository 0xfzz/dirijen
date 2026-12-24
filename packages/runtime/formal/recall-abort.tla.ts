/**
 * DIRECT — exercises cooperative recall cancellation in
 * `packages/runtime/src/recall/abort.ts` (`recallAbortError`, `throwIfAborted`,
 * `awaitWithSignal`).
 *
 * State: signal state (`none|aborted_reason|aborted_default|active`), promise
 * outcome (`resolve|reject`), and recorded async outcome.
 * Bounds: 4 signal shapes × 2 promise outcomes for async; plus sync abort checks.
 * Properties: aborted signals throw/reject with their Error reason or a default
 * `AbortError`; `throwIfAborted` leaves non-aborted/absent signals alone;
 * `awaitWithSignal` resolves fulfilled values, propagates rejections, and never
 * leaves a late abort overriding a settled promise.
 * Exclusions: real timer/interruption races from Effect timeouts (modeled by
 * recall-runtime's fail-open contract), listener leak diagnostics.
 * @covers packages/runtime/src/recall/abort.ts
 */
import { awaitWithSignal, recallAbortError, throwIfAborted } from '../src/recall/abort.ts';

type SignalKind = 'none' | 'aborted_reason' | 'aborted_default' | 'active';
type PromiseKind = 'resolve' | 'reject';
type Outcome = 'idle' | 'value' | 'reason' | 'abort_error' | 'rejected';

let signalKind: SignalKind = 'none';
let promiseKind: PromiseKind = 'resolve';
let outcome: Outcome = 'idle';
let syncSignalKind: SignalKind = 'none';
let syncOutcome: 'idle' | 'ok' | 'reason' | 'abort_error' = 'idle';

class FakeSignal {
  aborted: boolean;
  reason: unknown;
  private listeners: (() => void)[] = [];
  constructor(kind: SignalKind) {
    this.aborted = kind === 'aborted_reason' || kind === 'aborted_default';
    this.reason = kind === 'aborted_reason' ? new Error('stop-now') : undefined;
  }
  addEventListener(_event: string, listener: () => void) {
    this.listeners.push(listener);
    if (this.aborted) listener();
  }
  removeEventListener(_event: string, listener: () => void) {
    this.listeners = this.listeners.filter((item) => item !== listener);
  }
}

export const runAbortCase = async (nextSignal: SignalKind, nextPromise: PromiseKind) => {
  signalKind = nextSignal;
  promiseKind = nextPromise;
  outcome = 'idle';
  const signal = nextSignal === 'none' ? undefined : (new FakeSignal(nextSignal) as unknown as AbortSignal);
  try {
    const promise = promiseKind === 'resolve' ? Promise.resolve('value') : Promise.reject(new Error('boom'));
    const value = await awaitWithSignal(promise, signal);
    outcome = value === 'value' ? 'value' : 'rejected';
  } catch (error) {
    const named = (error as { name?: string }).name;
    if (named === 'AbortError') outcome = 'abort_error';
    else if ((error as { message?: string }).message === 'stop-now') outcome = 'reason';
    else outcome = 'rejected';
  }
};

export const checkSyncAbort = (nextSignal: SignalKind) => {
  syncSignalKind = nextSignal;
  syncOutcome = 'idle';
  const signal = nextSignal === 'none' ? undefined : (new FakeSignal(nextSignal) as unknown as AbortSignal);
  try {
    throwIfAborted(signal);
    syncOutcome = 'ok';
  } catch (error) {
    syncOutcome = (error as { name?: string }).name === 'AbortError' ? 'abort_error' : 'reason';
  }
};

export const asyncAbortOutcomeMatchesSignal = () => {
  if (outcome === 'idle') return true;
  if (signalKind === 'none') {
    return promiseKind === 'resolve' ? outcome === 'value' : outcome === 'rejected';
  }
  if (signalKind === 'aborted_reason') return outcome === 'reason';
  if (signalKind === 'aborted_default') return outcome === 'abort_error';
  return promiseKind === 'resolve' ? outcome === 'value' : outcome === 'rejected';
};

export const syncAbortOutcomeMatchesSignal = () => {
  if (syncOutcome === 'idle') return true;
  if (syncSignalKind === 'none' || syncSignalKind === 'active') return syncOutcome === 'ok';
  if (syncSignalKind === 'aborted_reason') return syncOutcome === 'reason';
  return syncOutcome === 'abort_error';
};

export const abortErrorPreservesErrorReason = () => {
  const reason = new Error('mine');
  const signal = { aborted: true, reason } as unknown as AbortSignal;
  return recallAbortError(signal) === reason && recallAbortError(undefined).name === 'AbortError';
};

import { WireError } from './wire-error.ts';

export interface DeadlineHandle {
  readonly signal: AbortSignal;
  /** True when the deadline (not a parent abort) fired. */
  timedOut(): boolean;
  /** Release the timer + parent listener. Always call exactly once. */
  cleanup(): void;
}

/**
 * Combine a caller signal with a hard deadline. The returned signal aborts
 * when either fires; `timedOut()` distinguishes the deadline so callers can
 * surface a timeout error instead of a generic abort.
 */
export function withDeadline(timeoutMs: number, parent?: AbortSignal): DeadlineHandle {
  const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  const signals = [parent, timeout].filter((signal): signal is AbortSignal => signal !== undefined);
  const signal =
    signals.length === 0
      ? new AbortController().signal
      : signals.length === 1
        ? (signals[0] as AbortSignal)
        : AbortSignal.any(signals);
  return {
    signal,
    timedOut: () => timeout?.aborted === true,
    cleanup: () => {
      // `AbortSignal.timeout` timers are unref'd and `AbortSignal.any` has no
      // listeners to release; kept for the DeadLineHandle API.
    },
  };
}

export interface BoundedFetchHandle {
  readonly response: Response;
  readonly deadline: DeadlineHandle;
  readonly timeoutMs: number;
  /** Release the deadline timer + parent listener. Idempotent. */
  done(): void;
}

export function timeoutError(timeoutMs: number): WireError {
  return new WireError(0, 'TIMEOUT', `request timed out after ${timeoutMs} ms`);
}

/**
 * Run a body read (`res.text()`, `res.json()`, …) under a live deadline
 * handle. The read races the deadline signal: expiry surfaces as
 * `WireError(0, 'TIMEOUT')` even if the underlying body ignores abort,
 * while a parent abort surfaces as the parent signal's own abort reason.
 */
export async function readBoundedBody<T>(handle: BoundedFetchHandle, read: () => Promise<T>): Promise<T> {
  const { signal } = handle.deadline;
  let onAbort: (() => void) | undefined;
  let settleAborted: (() => void) | undefined;
  const aborted = new Promise<never>((resolve, reject) => {
    settleAborted = (): void => resolve(undefined as never);
    onAbort = (): void => {
      if (handle.deadline.timedOut()) reject(timeoutError(handle.timeoutMs));
      else reject(signal.reason ?? new DOMException('aborted', 'AbortError'));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([(async () => read())(), aborted]);
  } catch (error) {
    // A real fetch body rejects with AbortError when the deadline aborts its
    // signal; normalize any deadline expiry (headers or body) to TIMEOUT.
    if (handle.deadline.timedOut()) throw timeoutError(handle.timeoutMs);
    throw error;
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
    // Settle the losing race arm so no listener/closure stays pending once the
    // body finished; the settled result is never read after `race` resolves.
    settleAborted?.();
  }
}

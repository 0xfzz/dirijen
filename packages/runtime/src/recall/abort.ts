/**
 * Cooperative cancellation helpers for recall's Promise-based gathers.
 *
 * A JS Promise cannot be cancelled directly. Racing an awaited operation with
 * the caller's AbortSignal lets the gather stop immediately and skip all later
 * side effects, while cancellation-aware deps (e.g. native transcript loading)
 * can also observe the signal directly.
 */

export function recallAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('recall aborted');
  error.name = 'AbortError';
  return error;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw recallAbortError(signal);
}

export function awaitWithSignal<T>(promise: Promise<T> | T, signal?: AbortSignal): Promise<T> {
  const awaited = Promise.resolve(promise);
  if (!signal) return awaited;
  if (signal.aborted) {
    // The caller is abandoning the input promise; consume any later rejection
    // so an aborted recall cannot trigger an unhandled rejection.
    void awaited.catch(() => {});
    return Promise.reject(recallAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(recallAbortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    awaited.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

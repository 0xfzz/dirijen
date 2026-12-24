import { useCallback, useEffect, useReducer, useRef } from 'react';
import {
  type AsyncResourceEvent,
  type AsyncResourceSnapshot,
  asyncResourceReducer,
  initialAsyncResourceSnapshot,
  resolveAsyncResourceError,
  shouldApplyAsyncResponse,
} from './hook-policy.ts';

export interface AsyncResourceLoadContext {
  readonly signal: AbortSignal;
}

export interface UseAsyncResourceOptions<T> {
  /** Fetch one resource snapshot; `signal` aborts when dependencies change or the component unmounts. */
  readonly load: (context: AsyncResourceLoadContext) => Promise<T>;
  /** Disable loading entirely while preserving the current data/error snapshot. */
  readonly enabled?: boolean | undefined;
  /** Inputs besides `enabled` and retry that invalidate the resource. */
  readonly deps?: readonly unknown[] | undefined;
  /** Seed and reset target (used by `resetOnLoad` and `resetOnError`). */
  readonly initialData?: T | undefined;
  /** Clear data back to `initialData` when a new load starts. */
  readonly resetOnLoad?: boolean | undefined;
  /** Clear data back to `initialData` when a load fails. */
  readonly resetOnError?: boolean | undefined;
  readonly formatError?: ((caught: unknown) => string) | undefined;
  readonly onStart?: (() => void) | undefined;
  readonly onSuccess?: ((data: T) => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
}

export interface AsyncResourceState<T> {
  readonly data: T | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly retry: () => void;
}

/**
 * One owner for the request lifecycle repeated by popovers and dialogs:
 * stale-response cancellation, loading/error state, cleanup, and retry.
 * Callers keep query construction and derived UI state outside.
 */
export function useAsyncResource<T>(options: UseAsyncResourceOptions<T>): AsyncResourceState<T> {
  const { enabled = true, deps = [], initialData, resetOnLoad = false, resetOnError = false } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [snapshot, dispatch] = useReducer(
    (state: AsyncResourceSnapshot<T>, event: AsyncResourceEvent<T>) => asyncResourceReducer(state, event),
    initialData,
    initialAsyncResourceSnapshot,
  );
  const { data, loading, error, retryNonce } = snapshot;

  useEffect(() => {
    void retryNonce;
    if (!enabled) {
      dispatch({ type: 'disabled' });
      return;
    }

    const controller = new AbortController();
    const current = optionsRef.current;
    let live = true;

    current.onStart?.();
    dispatch({ type: 'start', resetOnLoad, initialData });

    void Promise.resolve()
      .then(() => current.load({ signal: controller.signal }))
      .then((value) => {
        if (!shouldApplyAsyncResponse(live, controller.signal.aborted)) return;
        dispatch({ type: 'success', value });
        current.onSuccess?.(value);
      })
      .catch((caught: unknown) => {
        if (!shouldApplyAsyncResponse(live, controller.signal.aborted)) return;
        const message = resolveAsyncResourceError(caught, current.formatError);
        dispatch({ type: 'error', message, resetOnError, initialData });
        current.onError?.(message);
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [enabled, retryNonce, resetOnLoad, resetOnError, initialData, ...deps]);

  const retry = useCallback(() => dispatch({ type: 'retry' }), []);
  return { data, loading, error, retry };
}

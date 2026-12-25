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
  /** Replace the snapshot after an in-place mutation (e.g. creating a folder). */
  readonly setData: (value: T | undefined) => void;
}

interface DependencyTracker {
  readonly objectIds: WeakMap<object, number>;
  readonly symbolIds: Map<symbol, number>;
  nextId: number;
}

function nextIdentity(tracker: DependencyTracker): number {
  tracker.nextId += 1;
  return tracker.nextId;
}

function dependencyToken(value: unknown, tracker: DependencyTracker): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'string') return `string:${JSON.stringify(value)}`;
  if (kind === 'boolean') return `boolean:${String(value)}`;
  if (kind === 'number') {
    if (Number.isNaN(value)) return 'number:NaN';
    if (Object.is(value, -0)) return 'number:-0';
    return `number:${String(value)}`;
  }
  if (kind === 'bigint') return `bigint:${String(value)}`;
  if (kind === 'symbol') {
    const symbol = value as symbol;
    let id = tracker.symbolIds.get(symbol);
    if (id === undefined) {
      id = nextIdentity(tracker);
      tracker.symbolIds.set(symbol, id);
    }
    return `symbol:${id}`;
  }
  const object = value as object;
  let id = tracker.objectIds.get(object);
  if (id === undefined) {
    id = nextIdentity(tracker);
    tracker.objectIds.set(object, id);
  }
  return `${kind}:${id}`;
}

/**
 * Stable dependency key for variable-length `deps` arrays.
 *
 * Comparing serialized tokens avoids spreading a variable-length array into
 * React's effect dependency list (which React rejects) while still treating a
 * newly-created array with equal primitive/identity elements as unchanged.
 */
function useDependencyKey(deps: readonly unknown[] | undefined): string {
  const trackerRef = useRef<DependencyTracker | null>(null);
  let tracker = trackerRef.current;
  if (tracker === null) {
    tracker = { objectIds: new WeakMap(), symbolIds: new Map(), nextId: 0 };
    trackerRef.current = tracker;
  }
  return JSON.stringify((deps ?? []).map((dependency) => dependencyToken(dependency, tracker)));
}

/**
 * One owner for the request lifecycle repeated by popovers and dialogs:
 * stale-response cancellation, loading/error state, cleanup, and retry.
 * Callers keep query construction and derived UI state outside.
 */
export function useAsyncResource<T>(options: UseAsyncResourceOptions<T>): AsyncResourceState<T> {
  const { enabled = true, deps, resetOnLoad = false, resetOnError = false } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const depsKey = useDependencyKey(deps);

  const [snapshot, dispatch] = useReducer(
    (state: AsyncResourceSnapshot<T>, event: AsyncResourceEvent<T>) => asyncResourceReducer(state, event),
    options.initialData,
    initialAsyncResourceSnapshot,
  );
  const { data, loading, error, retryNonce } = snapshot;

  useEffect(() => {
    void depsKey;
    void retryNonce;
    if (!enabled) {
      dispatch({ type: 'disabled' });
      return;
    }

    const controller = new AbortController();
    const current = optionsRef.current;
    let live = true;

    current.onStart?.();
    dispatch({
      type: 'start',
      resetOnLoad,
      initialData: current.initialData,
    });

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
        dispatch({
          type: 'error',
          message,
          resetOnError,
          initialData: current.initialData,
        });
        current.onError?.(message);
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [depsKey, enabled, resetOnError, resetOnLoad, retryNonce]);

  const retry = useCallback(() => dispatch({ type: 'retry' }), []);
  const setData = useCallback((value: T | undefined) => dispatch({ type: 'set', value }), []);
  return { data, loading, error, retry, setData };
}

/**
 * One snapshot-stream loader state machine.
 *
 * Owns the generation guard, in-flight loading flag, event buffering, lagged
 * stream reload, stale-response discard, seed-before-snapshot painting, and
 * subscription cleanup that every live client resource needs. Callers supply
 * the key (session id), a snapshot fetch, an `apply` commit, and optional live
 * item/seed hooks; on key change or unmount old generations can never commit.
 */
import type { StreamItem } from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useReducer, useRef } from 'react';

export interface StreamLoaderToken {
  readonly generation: number;
  isCurrent(): boolean;
}

export type StreamLoaderApplyResult = 'commit' | 'reload';

export interface UseStreamLoaderOptions<TSnapshot> {
  readonly key: string | null;
  readonly subscribe: (listener: (item: StreamItem) => void) => () => void;
  readonly load: (key: string, token: StreamLoaderToken) => Promise<TSnapshot>;
  /**
   * Commit a fetched snapshot together with all stream items buffered while it
   * was in flight. Return `reload` to discard the snapshot and fetch again
   * (for example a lagged gap arrived inside the buffer).
   */
  readonly apply: (
    key: string,
    snapshot: TSnapshot,
    buffered: readonly StreamItem[],
    token: StreamLoaderToken,
  ) => StreamLoaderApplyResult;
  /** Optional local-first seed read, run concurrently with `load`. */
  readonly seed?: (key: string, token: StreamLoaderToken) => Promise<unknown> | unknown;
  /** Paint a non-undefined seed before the authoritative snapshot arrives. */
  readonly onSeed?: (key: string, seed: unknown, token: StreamLoaderToken) => void;
  /** Handle a live item when no load is in flight (after lag detection). */
  readonly onItem?: (item: StreamItem, key: string) => void;
  /** Stream lag predicate; defaults to runtime `stream.lagged`. */
  readonly isLagged?: (item: StreamItem) => boolean;
  /** Notified before a lagged item starts a reload (e.g. drop cached entry). */
  readonly onLagged?: (key: string) => void;
  /**
   * Called when the active key changes. Return `false` to skip the initial
   * snapshot fetch (for example a reusable cached entry was restored).
   */
  readonly activate?: (key: string | null) => boolean | undefined;
  /** Called when leaving a key or unmounting (release listeners/references). */
  readonly deactivate?: (key: string | null) => void;
  /** Called synchronously when a load starts (clear queued live items). */
  readonly onBeforeLoad?: (key: string) => void;
  readonly onError?: (key: string, message: string, caught: unknown) => void;
}

export interface StreamLoaderState {
  readonly loading: boolean;
  readonly error: string | null;
  readonly reload: () => void;
  readonly setError: (message: string | null) => void;
}

interface LoaderUiState {
  readonly loading: boolean;
  readonly error: string | null;
}

type LoaderAction =
  | { readonly type: 'reset' }
  | { readonly type: 'load-start' }
  | { readonly type: 'load-success' }
  | { readonly type: 'load-error'; readonly message: string }
  | { readonly type: 'set-error'; readonly message: string | null };

function loaderReducer(state: LoaderUiState, action: LoaderAction): LoaderUiState {
  switch (action.type) {
    case 'reset':
      return state.loading || state.error !== null ? { loading: false, error: null } : state;
    case 'load-start':
      return state.loading ? state : { loading: true, error: state.error };
    case 'load-success':
      return state.loading || state.error !== null ? { loading: false, error: null } : state;
    case 'load-error':
      return { loading: false, error: action.message };
    case 'set-error':
      return state.error === action.message ? state : { ...state, error: action.message };
  }
}

function defaultIsLagged(item: StreamItem): boolean {
  return item.stream === 'runtime' && item.event.type === 'stream.lagged';
}

export function useStreamLoader<TSnapshot>(options: UseStreamLoaderOptions<TSnapshot>): StreamLoaderState {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { key } = options;
  const [state, dispatch] = useReducer(loaderReducer, { loading: false, error: null });
  const generationRef = useRef(0);
  const loadingRef = useRef(false);
  const bufferedRef = useRef<StreamItem[]>([]);
  const keyRef = useRef<string | null>(key);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const tokenFor = useCallback((generation: number): StreamLoaderToken => {
    return {
      generation,
      isCurrent: () => generationRef.current === generation,
    };
  }, []);

  const startLoad = useCallback(
    (loadKey: string): void => {
      const generation = generationRef.current + 1;
      generationRef.current = generation;
      loadingRef.current = true;
      bufferedRef.current = [];
      const token = tokenFor(generation);
      optionsRef.current.onBeforeLoad?.(loadKey);
      dispatch({ type: 'load-start' });

      const run = async (): Promise<void> => {
        try {
          const opts = optionsRef.current;
          // Start network and seed concurrently; observe rejections through a
          // result envelope so a fast network error is never unhandled while
          // the bounded seed read is still pending.
          const snapshotPromise = Promise.resolve()
            .then(() => opts.load(loadKey, token))
            .then(
              (value) => ({ ok: true as const, value }),
              (error: unknown) => ({ ok: false as const, error }),
            );
          if (opts.seed !== undefined) {
            const seed = await Promise.resolve()
              .then(() => opts.seed?.(loadKey, token))
              .catch(() => undefined);
            if (generation !== generationRef.current) return;
            if (seed !== undefined) {
              optionsRef.current.onSeed?.(loadKey, seed, token);
              if (generation !== generationRef.current) return;
            }
          }
          const result = await snapshotPromise;
          if (generation !== generationRef.current) return;
          if (!result.ok) throw result.error;
          const buffered = bufferedRef.current;
          const outcome = optionsRef.current.apply(loadKey, result.value, buffered, token);
          if (generation !== generationRef.current) return;
          if (outcome === 'reload') {
            bufferedRef.current = [];
            startLoad(loadKey);
            return;
          }
          bufferedRef.current = [];
          loadingRef.current = false;
          if (mountedRef.current) dispatch({ type: 'load-success' });
        } catch (caught) {
          if (generation !== generationRef.current) return;
          loadingRef.current = false;
          bufferedRef.current = [];
          const message = describeError(caught);
          if (mountedRef.current) dispatch({ type: 'load-error', message });
          optionsRef.current.onError?.(loadKey, message, caught);
        }
      };
      void run();
    },
    [tokenFor],
  );

  const reload = useCallback((): void => {
    const activeKey = keyRef.current;
    if (activeKey !== null) startLoad(activeKey);
  }, [startLoad]);

  const setError = useCallback((message: string | null): void => {
    if (mountedRef.current) dispatch({ type: 'set-error', message });
  }, []);

  useEffect(() => {
    keyRef.current = key;
    // Invalidate any prior generation and buffered items from the previous key.
    generationRef.current += 1;
    loadingRef.current = false;
    bufferedRef.current = [];
    dispatch({ type: 'reset' });

    if (key === null) {
      optionsRef.current.activate?.(null);
      return () => {
        optionsRef.current.deactivate?.(null);
      };
    }

    const shouldLoad = optionsRef.current.activate?.(key) ?? true;
    const unsubscribe = optionsRef.current.subscribe((item) => {
      const activeKey = keyRef.current;
      if (activeKey === null) return;
      const opts = optionsRef.current;
      const isLagged = opts.isLagged ?? defaultIsLagged;
      if (isLagged(item)) {
        opts.onLagged?.(activeKey);
        startLoad(activeKey);
        return;
      }
      if (loadingRef.current) {
        bufferedRef.current.push(item);
        return;
      }
      opts.onItem?.(item, activeKey);
    });

    if (shouldLoad) startLoad(key);

    return () => {
      generationRef.current += 1;
      loadingRef.current = false;
      bufferedRef.current = [];
      unsubscribe();
      optionsRef.current.deactivate?.(key);
    };
  }, [key, startLoad]);

  return { loading: state.loading, error: state.error, reload, setError };
}

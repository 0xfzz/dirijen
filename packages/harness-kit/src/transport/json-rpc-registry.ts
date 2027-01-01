/**
 * Shared JSON-RPC pending-request registry.
 *
 * One Effect-based implementation of request correlation, per-request
 * timeout/abort waiting, close/EOF/exit latching, and pending cleanup. Callers
 * inject the framed write function, an error factory (so each wrapper keeps its
 * public error taxonomy), and an optional Effect clock for deterministic tests.
 */
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';

export interface JsonRpcRequestWaitOptions {
  /** Fail and remove the pending entry if no response arrives in time. */
  readonly timeoutMs?: number | undefined;
  /** Abort waiting and remove the pending entry. */
  readonly signal?: AbortSignal | undefined;
}

export type JsonRpcFailureKind = 'timeout' | 'aborted' | 'closed' | 'ended';

export interface JsonRpcFailureInfo {
  readonly kind: JsonRpcFailureKind;
  readonly key: string;
  readonly label: string;
  readonly timeoutMs?: number | undefined;
  readonly reason?: string | undefined;
  readonly exitCode?: number | undefined;
  /** True when the request was rejected before it could be registered. */
  readonly atRequest?: boolean | undefined;
}

export interface JsonRpcPendingRegistryOptions {
  /** Write one serialized request payload frame. */
  readonly write: (payload: unknown) => void;
  /** Build the wrapper's error value for a pending/wait failure. */
  readonly makeError: (failure: JsonRpcFailureInfo) => unknown;
  /** Default per-request deadline; omitted means no client-wide deadline. */
  readonly defaultTimeoutMs?: number | undefined;
  /** Optional Effect clock for timeout scheduling (tests inject TestClock). */
  readonly clock?: Clock.Clock | undefined;
}

export interface JsonRpcPendingRegistry {
  request<T = unknown>(
    key: string,
    label: string,
    payload: unknown,
    options?: JsonRpcRequestWaitOptions,
  ): Promise<T>;
  resolvePending(key: string, value: unknown): boolean;
  rejectPending(key: string, error: unknown): boolean;
  /** Latch closed: reject pending requests and future requests as closed. */
  latchClosed(reason: string): void;
  /** Latch stdout EOF/child exit: reject pending and future requests as ended. */
  latchEnded(reason: string, exitCode?: number): void;
  readonly closedReason: string | undefined;
  readonly ended: boolean;
  readonly exitCode: number | undefined;
  isOpen(): boolean;
  pendingCount(): number;
}

interface PendingEntry {
  readonly label: string;
  readonly deferred: Deferred.Deferred<unknown, unknown>;
}

export function createJsonRpcPendingRegistry(opts: JsonRpcPendingRegistryOptions): JsonRpcPendingRegistry {
  const pending = new Map<string, PendingEntry>();
  const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
  const runPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
    effectContext === undefined ? Effect.runPromise(effect) : Effect.runPromiseWith(effectContext)(effect);

  let closedReason: string | undefined;
  let ended = false;
  let endedReason: string | undefined;
  let exitCode: number | undefined;

  const failPending = (kind: 'closed' | 'ended', reason: string, code?: number): void => {
    for (const [key, entry] of pending) {
      pending.delete(key);
      Deferred.doneUnsafe(
        entry.deferred,
        Effect.fail(
          opts.makeError({
            kind,
            key,
            label: entry.label,
            reason,
            ...(code === undefined ? {} : { exitCode: code }),
          }),
        ),
      );
    }
  };

  const rejectAtRequest = (
    kind: 'closed' | 'ended' | 'aborted',
    key: string,
    label: string,
    reason?: string,
    code?: number,
  ): Promise<never> =>
    Promise.reject(
      opts.makeError({
        kind,
        key,
        label,
        ...(reason === undefined ? {} : { reason }),
        ...(code === undefined ? {} : { exitCode: code }),
        atRequest: true,
      }),
    );

  return {
    request<T = unknown>(
      key: string,
      label: string,
      payload: unknown,
      requestOpts?: JsonRpcRequestWaitOptions,
    ): Promise<T> {
      if (closedReason !== undefined) {
        return rejectAtRequest('closed', key, label, closedReason);
      }
      if (ended) {
        return rejectAtRequest('ended', key, label, endedReason, exitCode);
      }
      const signal = requestOpts?.signal;
      if (signal?.aborted) {
        return rejectAtRequest('aborted', key, label);
      }

      const deferred = Deferred.makeUnsafe<unknown, unknown>();
      pending.set(key, { label, deferred });
      let wait: Effect.Effect<unknown, unknown> = Deferred.await(deferred);

      if (signal !== undefined) {
        wait = Effect.raceFirst(
          wait,
          Effect.callback<never, unknown>((resume) => {
            if (signal.aborted) {
              resume(Effect.fail(opts.makeError({ kind: 'aborted', key, label })));
              return Effect.void;
            }
            const onAbort = (): void => {
              resume(Effect.fail(opts.makeError({ kind: 'aborted', key, label })));
            };
            signal.addEventListener('abort', onAbort, { once: true });
            return Effect.sync(() => signal.removeEventListener('abort', onAbort));
          }),
        );
      }

      const timeoutMs = requestOpts?.timeoutMs ?? opts.defaultTimeoutMs;
      if (timeoutMs !== undefined) {
        wait = wait.pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(timeoutMs),
            orElse: () => Effect.fail(opts.makeError({ kind: 'timeout', key, label, timeoutMs })),
          }),
        );
      }

      const cleanup = Effect.sync(() => {
        if (pending.get(key)?.deferred === deferred) pending.delete(key);
      });
      try {
        opts.write(payload);
      } catch (error) {
        if (pending.get(key)?.deferred === deferred) pending.delete(key);
        throw error;
      }
      const promise = runPromise(wait.pipe(Effect.ensuring(cleanup))) as Promise<T>;
      // Keep rejection observability with the caller while preventing an
      // unhandled-rejection event if timeout/close settles before the caller awaits.
      void promise.catch(() => undefined);
      return promise;
    },

    resolvePending(key, value) {
      const entry = pending.get(key);
      if (!entry) return false;
      pending.delete(key);
      Deferred.doneUnsafe(entry.deferred, Effect.succeed(value));
      return true;
    },

    rejectPending(key, error) {
      const entry = pending.get(key);
      if (!entry) return false;
      pending.delete(key);
      Deferred.doneUnsafe(entry.deferred, Effect.fail(error));
      return true;
    },

    latchClosed(reason) {
      if (closedReason === undefined) closedReason = reason;
      failPending('closed', reason);
    },

    latchEnded(reason, code) {
      ended = true;
      endedReason = reason;
      if (code !== undefined) exitCode = code;
      failPending('ended', reason, code);
    },

    get closedReason() {
      return closedReason;
    },

    get ended() {
      return ended;
    },

    get exitCode() {
      return exitCode;
    },

    isOpen: () => closedReason === undefined && !ended,

    pendingCount: () => pending.size,
  };
}

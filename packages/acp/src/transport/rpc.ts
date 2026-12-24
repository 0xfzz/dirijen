/**
 * A minimal JSON-RPC 2.0 client over a child's stdin.
 *
 * It owns exactly one thing: matching responses to the requests that caused them,
 * and failing pending requests if the peer closes before answering. It knows
 * nothing about ACP methods, so it is reusable and testable with any `write`
 * function.
 *
 * Pending requests are `Deferred`s resolved by `settle()`; each wait has an
 * explicit timeout and abort signal, and its finalizer removes the entry on
 * timeout, interruption, or completion so abandoned requests cannot leak.
 */
import { DirijenError } from '@dirijen/protocol/adapter';
import { Cause, Deferred, Duration, Effect, Exit, Option } from 'effect';
import { AcpRpcAbortedError, AcpRpcClosedError, type AcpRpcError, AcpRpcTimeoutError } from '../errors.ts';
import { decodeRpcResponse } from './envelope.ts';
import type { RpcMessage } from './protocol.ts';

export interface RpcRequestOptions {
  /** Per-request timeout; overrides the client default. */
  readonly timeoutMs?: number | undefined;
  /** Abort the pending request (interrupts the Effect waiter and removes it). */
  readonly signal?: AbortSignal | undefined;
}

export interface RpcClientOptions {
  /** Default timeout for every request; omit for no client-wide deadline. */
  readonly requestTimeoutMs?: number | undefined;
}

export interface RpcClient {
  /** Send a request; resolves with the matching response (result OR error). */
  request(method: string, params: unknown, options?: RpcRequestOptions): Promise<RpcMessage>;
  /** Send a notification: no id, no reply. */
  notify(method: string, params: unknown): void;
  /** Answer a request that came FROM the peer. */
  respond(id: string | number, result: unknown): void;
  /** Feed an incoming response in. Returns true when it settled a pending request. */
  settle(message: unknown): boolean;
  /** Reject all in-flight requests (for example on stdout EOF or child exit). */
  rejectAll(reason: string): void;
  /** Diagnostic count of unresolved requests (optional for simple test doubles). */
  readonly pendingCount?: () => number;
}

interface PendingRequest {
  readonly method: string;
  readonly deferred: Deferred.Deferred<RpcMessage, AcpRpcError>;
}

function toDirijenError(method: string, error: AcpRpcError): Error {
  switch (error._tag) {
    case 'AcpRpcTimeoutError':
      return new DirijenError('INVALID_STATE', `${method}: no response within ${error.timeoutMs}ms`);
    case 'AcpRpcClosedError':
      return new DirijenError('INVALID_STATE', `${method}: ${error.reason}`);
    case 'AcpRpcAbortedError':
      return new DirijenError('INVALID_STATE', `${method}: request was aborted`);
  }
}

export function createRpcClient(write: (frame: string) => void, options: RpcClientOptions = {}): RpcClient {
  let nextId = 0;
  const pending = new Map<string, PendingRequest>();
  let closedReason: string | undefined;
  const send = (message: unknown): void => {
    if (closedReason !== undefined) return;
    write(`${JSON.stringify(message)}\n`);
  };

  const requestWait = (
    id: string,
    method: string,
    deferred: Deferred.Deferred<RpcMessage, AcpRpcError>,
    requestOptions: RpcRequestOptions | undefined,
  ): Effect.Effect<RpcMessage, AcpRpcError> => {
    const cleanup = Effect.sync(() => {
      pending.delete(id);
    });

    let wait: Effect.Effect<RpcMessage, AcpRpcError> = Deferred.await(deferred);
    const signal = requestOptions?.signal;
    if (signal !== undefined) {
      wait = Effect.raceFirst(
        wait,
        Effect.callback<never, AcpRpcError>((resume) => {
          if (signal.aborted) {
            resume(Effect.fail(new AcpRpcAbortedError({ method })));
            return Effect.void;
          }
          const onAbort = (): void => {
            resume(Effect.fail(new AcpRpcAbortedError({ method })));
          };
          signal.addEventListener('abort', onAbort, { once: true });
          return Effect.sync(() => {
            signal.removeEventListener('abort', onAbort);
          });
        }),
      );
    }

    wait = wait.pipe(
      Effect.onInterrupt(() => cleanup),
      Effect.ensuring(cleanup),
    );

    const timeoutMs = requestOptions?.timeoutMs ?? options.requestTimeoutMs;
    if (timeoutMs !== undefined) {
      wait = wait.pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(timeoutMs),
          orElse: () => Effect.fail(new AcpRpcTimeoutError({ method, timeoutMs })),
        }),
      );
    }
    return wait;
  };

  return {
    request(method, params, requestOptions) {
      if (closedReason !== undefined) {
        return Promise.reject(
          toDirijenError(method, new AcpRpcClosedError({ method, reason: closedReason })),
        );
      }
      nextId += 1;
      const id = String(nextId);
      const deferred = Deferred.makeUnsafe<RpcMessage, AcpRpcError>();
      pending.set(id, { method, deferred });
      try {
        send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        pending.delete(id);
        return Promise.reject(error);
      }

      const wait = requestWait(id, method, deferred, requestOptions);
      return Effect.runPromiseExit(wait).then((exit) => {
        if (Exit.isSuccess(exit)) return exit.value;
        const expected = Cause.findErrorOption(exit.cause);
        if (Option.isSome(expected)) throw toDirijenError(method, expected.value);
        throw Cause.squash(exit.cause);
      });
    },

    notify: (method, params) => send({ jsonrpc: '2.0', method, params }),

    respond: (id, result) => send({ jsonrpc: '2.0', id, result }),

    settle(input) {
      const message = decodeRpcResponse(input);
      if (!message || message.id === undefined) return false;
      const key = String(message.id);
      const entry = pending.get(key);
      if (!entry) return false;
      pending.delete(key);
      Deferred.doneUnsafe(entry.deferred, Effect.succeed(message));
      return true;
    },

    rejectAll(reason) {
      if (closedReason === undefined) closedReason = reason;
      for (const [key, entry] of pending) {
        pending.delete(key);
        Deferred.doneUnsafe(
          entry.deferred,
          Effect.fail(new AcpRpcClosedError({ method: entry.method, reason })),
        );
      }
    },

    pendingCount: () => pending.size,
  };
}

/**
 * A minimal JSON-RPC 2.0 client over a child's stdin.
 *
 * It owns exactly one thing: matching responses to the requests that caused them,
 * and failing pending requests if the peer closes before answering. It knows
 * nothing about ACP methods, so it is reusable and testable with any `write`
 * function.
 *
 * Pending request state, timeout/abort waits, and close latching delegate to the
 * shared `@dirijen/harness-kit` JSON-RPC registry; this wrapper supplies ACP's
 * monotonic ids, envelope validation, and error taxonomy.
 */
import { createJsonRpcPendingRegistry } from '@dirijen/harness-kit';
import { DirijenError } from '@dirijen/protocol/adapter';
import type * as Clock from 'effect/Clock';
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
  /** Optional Effect clock for deterministic timeout tests. */
  readonly clock?: Clock.Clock | undefined;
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

function asAcpRpcError(error: unknown): AcpRpcError | undefined {
  if (typeof error !== 'object' || error === null || !('_tag' in error)) return undefined;
  const tag = (error as { _tag?: unknown })._tag;
  if (tag === 'AcpRpcTimeoutError' || tag === 'AcpRpcClosedError' || tag === 'AcpRpcAbortedError') {
    return error as AcpRpcError;
  }
  return undefined;
}

function mapRpcError(method: string, error: unknown): unknown {
  const typed = asAcpRpcError(error);
  return typed === undefined ? error : toDirijenError(method, typed);
}

export function createRpcClient(write: (frame: string) => void, options: RpcClientOptions = {}): RpcClient {
  let nextId = 0;
  const registry = createJsonRpcPendingRegistry({
    write: (payload) => write(`${JSON.stringify(payload)}\n`),
    makeError: (failure): AcpRpcError => {
      switch (failure.kind) {
        case 'timeout':
          return new AcpRpcTimeoutError({
            method: failure.label,
            timeoutMs: failure.timeoutMs ?? options.requestTimeoutMs ?? 0,
          });
        case 'aborted':
          return new AcpRpcAbortedError({ method: failure.label });
        case 'closed':
        case 'ended':
          return new AcpRpcClosedError({ method: failure.label, reason: failure.reason ?? 'closed' });
      }
    },
    ...(options.requestTimeoutMs !== undefined ? { defaultTimeoutMs: options.requestTimeoutMs } : {}),
    ...(options.clock !== undefined ? { clock: options.clock } : {}),
  });

  const send = (message: unknown): void => {
    if (registry.closedReason !== undefined) return;
    write(`${JSON.stringify(message)}\n`);
  };

  return {
    request(method, params, requestOptions) {
      if (registry.closedReason !== undefined) {
        const rejected = Promise.reject(
          toDirijenError(method, new AcpRpcClosedError({ method, reason: registry.closedReason })),
        );
        void rejected.catch(() => undefined);
        return rejected;
      }
      nextId += 1;
      const id = String(nextId);
      let pending: Promise<RpcMessage>;
      try {
        pending = registry.request<RpcMessage>(
          id,
          method,
          { jsonrpc: '2.0', id, method, params },
          {
            ...(requestOptions?.timeoutMs !== undefined ? { timeoutMs: requestOptions.timeoutMs } : {}),
            ...(requestOptions?.signal !== undefined ? { signal: requestOptions.signal } : {}),
          },
        );
      } catch (error) {
        const rejected = Promise.reject(error);
        void rejected.catch(() => undefined);
        return rejected;
      }
      const mapped = pending.then(
        (message) => message,
        (error: unknown) => {
          throw mapRpcError(method, error);
        },
      );
      // Keep rejection observability with the caller while preventing an
      // unhandled-rejection event if timeout/close settles before the caller awaits.
      void mapped.catch(() => undefined);
      return mapped;
    },

    notify: (method, params) => send({ jsonrpc: '2.0', method, params }),

    respond: (id, result) => send({ jsonrpc: '2.0', id, result }),

    settle(input) {
      const message = decodeRpcResponse(input);
      if (!message || message.id === undefined) return false;
      return registry.resolvePending(String(message.id), message);
    },

    rejectAll(reason) {
      registry.latchClosed(reason);
    },

    pendingCount: () => registry.pendingCount(),
  };
}

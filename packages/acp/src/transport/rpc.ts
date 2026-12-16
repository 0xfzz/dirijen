/**
 * A minimal JSON-RPC 2.0 client over a child's stdin.
 *
 * It owns exactly one thing: matching responses to the requests that caused them,
 * and failing pending requests if the peer closes before answering. It knows
 * nothing about ACP methods, so it is reusable and testable with any `write`
 * function.
 */
import { DirijenError } from '@dirijen/protocol/adapter';
import type { RpcMessage } from './protocol.ts';

export interface RpcClient {
  /** Send a request; resolves with the matching response (result OR error). */
  request(method: string, params: unknown): Promise<RpcMessage>;
  /** Send a notification: no id, no reply. */
  notify(method: string, params: unknown): void;
  /** Answer a request that came FROM the peer. */
  respond(id: string | number, result: unknown): void;
  /** Feed an incoming response in. Returns true when it settled a pending request. */
  settle(message: RpcMessage): boolean;
  /** Reject all in-flight requests (for example on stdout EOF or child exit). */
  rejectAll(reason: string): void;
}

interface PendingRequest {
  readonly method: string;
  resolve(message: RpcMessage): void;
  reject(error: unknown): void;
}

export function createRpcClient(write: (frame: string) => void): RpcClient {
  let nextId = 0;
  const pending = new Map<string, PendingRequest>();
  const send = (message: unknown): void => write(`${JSON.stringify(message)}\n`);

  return {
    request(method, params) {
      nextId += 1;
      const id = String(nextId);
      return new Promise<RpcMessage>((resolve, reject) => {
        pending.set(id, { method, resolve, reject });
        send({ jsonrpc: '2.0', id, method, params });
      });
    },

    notify: (method, params) => send({ jsonrpc: '2.0', method, params }),

    respond: (id, result) => send({ jsonrpc: '2.0', id, result }),

    settle(message) {
      if (message.id === undefined || message.method !== undefined) return false;
      const key = String(message.id);
      const entry = pending.get(key);
      if (!entry) return false;
      pending.delete(key);
      entry.resolve(message);
      return true;
    },

    rejectAll(reason) {
      for (const [key, entry] of pending) {
        pending.delete(key);
        entry.reject(new DirijenError('INVALID_STATE', `${entry.method}: ${reason}`));
      }
    },
  };
}

/**
 * A minimal JSON-RPC 2.0 client over a child's stdin.
 *
 * It owns exactly one thing: matching responses to the requests that caused them.
 * It knows nothing about ACP methods, so it is reusable and testable with any
 * `write` function.
 */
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
}

export function createRpcClient(write: (frame: string) => void): RpcClient {
  let nextId = 0;
  const pending = new Map<string, (message: RpcMessage) => void>();
  const send = (message: unknown): void => write(`${JSON.stringify(message)}\n`);

  return {
    request(method, params) {
      nextId += 1;
      const id = String(nextId);
      return new Promise<RpcMessage>((resolve) => {
        pending.set(id, resolve);
        send({ jsonrpc: '2.0', id, method, params });
      });
    },

    notify: (method, params) => send({ jsonrpc: '2.0', method, params }),

    respond: (id, result) => send({ jsonrpc: '2.0', id, result }),

    settle(message) {
      if (message.id === undefined || message.method !== undefined) return false;
      const key = String(message.id);
      const resolve = pending.get(key);
      if (!resolve) return false;
      pending.delete(key);
      resolve(message);
      return true;
    },
  };
}

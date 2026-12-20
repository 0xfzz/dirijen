/**
 * A JSON-RPC client over a child's stdio — the transport `codex app-server` speaks.
 *
 * The protocol is JSON-RPC "lite": messages carry `id`, `method`, `params`, `result`
 * or `error`, but no `jsonrpc` field. Three kinds arrive on stdout:
 *   - a response to one of our requests (has `id`, and `result` or `error`);
 *   - a notification (`method`, no `id`) — progress, items, turn ends;
 *   - a server request (`method` AND `id`) — an approval the server wants answered.
 *
 * Nothing here knows what the methods mean. That is the adapter's job.
 */

import { isRecord, startJsonRpcStdioTransport } from '@dirijen/exec';
import { type AdapterCtx, DirijenError } from '@dirijen/protocol/adapter';

export interface RpcNotification {
  method: string;
  params: unknown;
}

export interface RpcServerRequest {
  id: string | number;
  method: string;
  params: unknown;
}

export interface RpcClient {
  request<T = unknown>(
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<T>;
  notify(method: string, params?: unknown): void;
  onNotification(handler: (note: RpcNotification) => void): void;
  onServerRequest(handler: (req: RpcServerRequest) => void): void;
  respond(id: string | number, result: unknown): void;
  /** Refuse a server request we do not handle, so the server does not wait forever. */
  respondError(id: string | number, message: string): void;
  /** Resolves with the exit code once the process has ended. */
  readonly exited: Promise<number>;
  close(): Promise<void>;
}

export function startRpc(
  ctx: AdapterCtx,
  argv: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): RpcClient {
  const notificationHandlers: Array<(note: RpcNotification) => void> = [];
  const serverRequestHandlers: Array<(req: RpcServerRequest) => void> = [];
  let seq = 0;

  const dispatch = (message: Record<string, unknown>): void => {
    const hasId = message['id'] !== undefined && message['id'] !== null;
    if (hasId && typeof message['method'] !== 'string') {
      const key = String(message['id']);
      if (isRecord(message['error'])) {
        transport.rejectPending(
          key,
          new DirijenError('INVALID_STATE', `${String(message['error']['message'] ?? 'error')}`),
        );
      } else {
        transport.resolvePending(key, message['result']);
      }
      return;
    }
    if (typeof message['method'] !== 'string') return;
    if (hasId) {
      for (const handler of serverRequestHandlers) {
        handler({
          id: message['id'] as string | number,
          method: message['method'],
          params: message['params'],
        });
      }
      return;
    }
    for (const handler of notificationHandlers)
      handler({ method: message['method'], params: message['params'] });
  };

  const transport = startJsonRpcStdioTransport({
    ctx,
    argv,
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
    label: 'app-server',
    onMessage: dispatch,
  });

  return {
    request<T>(
      method: string,
      params?: unknown,
      options?: { timeoutMs?: number; signal?: AbortSignal },
    ): Promise<T> {
      seq += 1;
      const id = seq;
      return transport.request<T>(String(id), method, { id, method, params: params ?? {} }, options);
    },

    notify(method, params) {
      transport.send({ method, params: params ?? {} });
    },

    onNotification(handler) {
      notificationHandlers.push(handler);
    },

    onServerRequest(handler) {
      serverRequestHandlers.push(handler);
    },

    respond(id, result) {
      transport.send({ id, result });
    },

    respondError(id, message) {
      transport.send({ id, error: { code: -32601, message } });
    },

    exited: transport.exited,
    close: () => transport.close(),
  };
}

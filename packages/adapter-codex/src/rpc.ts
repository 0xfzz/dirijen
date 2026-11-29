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
import type { Child, CoreCtx } from '@dirijen/core/adapter';
import { DirijenError } from '@dirijen/core/adapter';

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
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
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

type Pending = { resolve(value: unknown): void; reject(error: unknown): void; method: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function startRpc(
  ctx: CoreCtx,
  argv: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): RpcClient {
  const [command, ...args] = argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', 'launch.argv is empty');
  const child: Child = ctx.spawn(command, args, { cwd: opts.cwd, env: opts.env });

  const pending = new Map<number, Pending>();
  const notificationHandlers: Array<(note: RpcNotification) => void> = [];
  const serverRequestHandlers: Array<(req: RpcServerRequest) => void> = [];
  let seq = 0;
  let closed = false;

  const write = (message: unknown): void => {
    if (closed) return;
    child.write(`${JSON.stringify(message)}\n`);
  };

  const dispatch = (message: Record<string, unknown>): void => {
    const hasId = message.id !== undefined && message.id !== null;
    if (hasId && typeof message.method !== 'string') {
      const entry = pending.get(Number(message.id));
      if (!entry) return;
      pending.delete(Number(message.id));
      if (isRecord(message.error)) {
        entry.reject(
          new DirijenError(
            'INVALID_STATE',
            `${entry.method} failed: ${String(message.error.message ?? 'error')}`,
          ),
        );
      } else {
        entry.resolve(message.result);
      }
      return;
    }
    if (typeof message.method !== 'string') return;
    if (hasId) {
      for (const handler of serverRequestHandlers) {
        handler({ id: message.id as string | number, method: message.method, params: message.params });
      }
      return;
    }
    for (const handler of notificationHandlers) handler({ method: message.method, params: message.params });
  };

  // Responses and notifications are read in one loop, in arrival order.
  void (async () => {
    try {
      for await (const line of ctx.lines(child.stdout)) {
        if (!line.trim()) continue;
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (isRecord(message)) dispatch(message);
      }
    } catch {
      /* the pipe closed with the process */
    }
    // The process is gone: nothing pending will ever be answered.
    for (const [id, entry] of pending) {
      pending.delete(id);
      entry.reject(new DirijenError('INVALID_STATE', `${entry.method}: the app server exited`));
    }
  })();

  void (async () => {
    try {
      for await (const line of ctx.lines(child.stderr)) ctx.log.debug({ msg: 'app-server stderr', line });
    } catch {
      /* closed with the process */
    }
  })();

  return {
    request<T>(method: string, params?: unknown): Promise<T> {
      if (closed)
        return Promise.reject(new DirijenError('INVALID_STATE', `${method}: the app server is closed`));
      seq += 1;
      const id = seq;
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
        write({ id, method, params: params ?? {} });
      });
    },

    notify(method, params) {
      write({ method, params: params ?? {} });
    },

    onNotification(handler) {
      notificationHandlers.push(handler);
    },

    onServerRequest(handler) {
      serverRequestHandlers.push(handler);
    },

    respond(id, result) {
      write({ id, result });
    },

    respondError(id, message) {
      write({ id, error: { code: -32601, message } });
    },

    exited: child.exited,

    async close() {
      if (closed) return;
      closed = true;
      child.end();
      await child.stop();
    },
  };
}

/**
 * JSONL RPC transport over `pi --mode rpc` stdio.
 *
 * Pi uses strict LF-only JSONL framing: U+2028 / U+2029 are valid inside JSON
 * strings and must NOT split records (unlike Node's `readline`), so stdout is
 * decoded as UTF-8 chunks and split strictly on `\n` (stripping optional `\r`).
 */

import { readLfLines, startJsonRpcStdioTransport, str } from '@dirijen/harness-kit';
import { type AdapterCtx, DirijenError } from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR } from './descriptor.ts';

export { readLfLines };

export interface PiRpcClient {
  request<T = unknown>(
    type: string,
    payload?: Record<string, unknown>,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>;
  respondUi(response: Record<string, unknown>): void;
  onEvent(handler: (record: Record<string, unknown>) => void): void;
  onUiRequest(handler: (record: Record<string, unknown>) => void): void;
  /** False once the transport is closed or stdout EOF/child exit latched. */
  isOpen(): boolean;
  readonly exited: Promise<number>;
  close(): Promise<void>;
}

export function startPiRpc(
  ctx: AdapterCtx,
  argv: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): PiRpcClient {
  const eventHandlers: Array<(record: Record<string, unknown>) => void> = [];
  const uiHandlers: Array<(record: Record<string, unknown>) => void> = [];
  let seq = 0;

  const dispatch = (record: Record<string, unknown>): void => {
    if (record['type'] === 'response') {
      const id = str(record['id']);
      if (!id) return;
      if (record['success'] === false) {
        transport.rejectPending(id, new DirijenError('INVALID_STATE', str(record['error']) ?? 'error'));
      } else {
        transport.resolvePending(id, record['data']);
      }
      return;
    }

    if (record['type'] === 'extension_ui_request') {
      for (const handler of uiHandlers) handler(record);
      return;
    }

    for (const handler of eventHandlers) handler(record);
  };

  const transport = startJsonRpcStdioTransport({
    ctx,
    argv,
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
    label: PI_DESCRIPTOR.rpcLabel,
    lineReader: readLfLines,
    onMessage: dispatch,
    gracefulExitMs: PI_DESCRIPTOR.timeouts.rpcGracefulExitMs,
  });

  return {
    request<T>(
      type: string,
      payload?: Record<string, unknown>,
      options?: { readonly timeoutMs?: number },
    ): Promise<T> {
      seq += 1;
      const id = `pi-${seq}`;
      return transport.request<T>(
        id,
        type,
        { ...(payload ?? {}), id, type },
        {
          ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        },
      );
    },

    respondUi(response: Record<string, unknown>): void {
      transport.send(response);
    },

    onEvent(handler): void {
      eventHandlers.push(handler);
    },

    onUiRequest(handler): void {
      uiHandlers.push(handler);
    },

    exited: transport.exited,
    isOpen: () => transport.isOpen(),
    close: () => transport.close(),
  };
}

/**
 * JSONL RPC transport over `pi --mode rpc` stdio.
 *
 * Pi uses strict LF-only JSONL framing: U+2028 / U+2029 are valid inside JSON
 * strings and must NOT split records (unlike Node's `readline`), so stdout is
 * decoded as UTF-8 chunks and split strictly on `\n` (stripping optional `\r`).
 */
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { type Child, type CoreCtx, DirijenError } from '@dirijen/core/adapter';
import { isRecord, str } from '@dirijen/exec';

export interface PiRpcClient {
  request<T = unknown>(type: string, payload?: Record<string, unknown>): Promise<T>;
  respondUi(response: Record<string, unknown>): void;
  onEvent(handler: (record: Record<string, unknown>) => void): void;
  onUiRequest(handler: (record: Record<string, unknown>) => void): void;
  readonly exited: Promise<number>;
  close(): Promise<void>;
}

type Pending = {
  command: string;
  resolve(value: unknown): void;
  reject(error: unknown): void;
};

/**
 * Iterate strict LF-delimited lines from a readable stream, honoring stream
 * backpressure and ignoring U+2028/U+2029 inside JSON string literals.
 */
export async function* readLfLines(stream: Readable): AsyncIterable<string> {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk as Buffer);
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const raw = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      yield raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      nl = buffer.indexOf('\n');
    }
  }
  buffer += decoder.end();
  if (buffer.length > 0) {
    yield buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
  }
}

export function startPiRpc(
  ctx: CoreCtx,
  argv: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): PiRpcClient {
  const [command, ...args] = argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', 'pi rpc argv is empty');
  const child: Child = ctx.spawn(command, args, { cwd: opts.cwd, env: opts.env });

  const pending = new Map<string, Pending>();
  const eventHandlers: Array<(record: Record<string, unknown>) => void> = [];
  const uiHandlers: Array<(record: Record<string, unknown>) => void> = [];
  let seq = 0;
  let closed = false;

  const writeLine = (payload: unknown): void => {
    if (closed) return;
    child.write(`${JSON.stringify(payload)}\n`);
  };

  const dispatch = (record: Record<string, unknown>): void => {
    if (record.type === 'response') {
      const id = str(record.id);
      if (!id) return;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (record.success === false) {
        entry.reject(
          new DirijenError('INVALID_STATE', `${entry.command} failed: ${str(record.error) ?? 'error'}`),
        );
      } else {
        entry.resolve(record.data);
      }
      return;
    }

    if (record.type === 'extension_ui_request') {
      for (const handler of uiHandlers) handler(record);
      return;
    }

    for (const handler of eventHandlers) handler(record);
  };

  void (async () => {
    try {
      for await (const line of readLfLines(child.stdout)) {
        if (!line.trim()) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          ctx.log.debug({ msg: 'pi rpc non-json stdout', line });
          continue;
        }
        if (isRecord(parsed)) dispatch(parsed);
      }
    } catch {
      /* pipe closed with the process */
    }
    for (const [id, entry] of pending) {
      pending.delete(id);
      entry.reject(new DirijenError('INVALID_STATE', `${entry.command}: pi rpc exited`));
    }
  })();

  void (async () => {
    try {
      for await (const line of ctx.lines(child.stderr)) {
        ctx.log.debug({ msg: 'pi rpc stderr', line });
      }
    } catch {
      /* pipe closed with the process */
    }
  })();

  return {
    request<T>(type: string, payload?: Record<string, unknown>): Promise<T> {
      if (closed) {
        return Promise.reject(new DirijenError('INVALID_STATE', `${type}: pi rpc is closed`));
      }
      seq += 1;
      const id = `pi-${seq}`;
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { command: type, resolve: resolve as (v: unknown) => void, reject });
        writeLine({ ...(payload ?? {}), id, type });
      });
    },

    respondUi(response: Record<string, unknown>): void {
      writeLine(response);
    },

    onEvent(handler): void {
      eventHandlers.push(handler);
    },

    onUiRequest(handler): void {
      uiHandlers.push(handler);
    },

    exited: child.exited,

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      for (const [id, entry] of pending) {
        pending.delete(id);
        entry.reject(new DirijenError('INVALID_STATE', `${entry.command}: pi rpc closed`));
      }
      // Request orderly shutdown via stdin EOF first so Pi can flush its session file.
      child.end();
      await Promise.race([child.exited, ctx.sleep(500).catch(() => undefined)]);
      await child.stop();
    },
  };
}

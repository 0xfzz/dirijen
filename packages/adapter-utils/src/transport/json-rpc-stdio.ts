/**
 * Shared JSONL stdio transport and subprocess capture helpers over `AdapterCtx`.
 *
 * Centralizes child spawning, line-framed JSON parsing, pending request
 * tracking with EOF failure propagation, stderr logging, and clean process-tree
 * shutdown so wrappers do not duplicate stdio plumbing.
 */

import { createCtx } from '@dirijen/platform';
import { type AdapterCtx, type ByteStream, type Child, DirijenError } from '@dirijen/protocol/adapter';
import { isRecord } from '../data/get.ts';

/**
 * Iterate strict LF-delimited lines from a byte stream using Web `TextDecoder`,
 * preserving Unicode line/paragraph separators (U+2028 / U+2029) inside JSON.
 */
export async function* readLfLines(stream: ByteStream): AsyncIterable<string> {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const raw = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      yield raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      nl = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0) {
    yield buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
  }
}

export interface JsonRpcStdioOptions {
  readonly ctx: AdapterCtx;
  readonly argv: readonly string[];
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly label: string;
  readonly lineReader?: (stream: ByteStream) => AsyncIterable<string>;
  readonly onMessage: (record: Record<string, unknown>) => void;
  /** Optional grace wait after stdin EOF before forcing tree termination. */
  readonly gracefulExitMs?: number;
}

export interface JsonRpcStdioTransport {
  send(payload: unknown): void;
  request<T = unknown>(key: string, label: string, payload: unknown): Promise<T>;
  resolvePending(key: string, value: unknown): boolean;
  rejectPending(key: string, error: unknown): boolean;
  readonly exited: Promise<number>;
  close(): Promise<void>;
}

interface PendingEntry {
  readonly label: string;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

/** Start a long-lived JSONL stdio child transport backed by `AdapterCtx`. */
export function startJsonRpcStdioTransport(opts: JsonRpcStdioOptions): JsonRpcStdioTransport {
  const { ctx, label } = opts;
  const [command, ...args] = opts.argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', `${label} argv is empty`);

  const child: Child = ctx.spawn(command, args, {
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
  });
  const pending = new Map<string, PendingEntry>();
  let closed = false;

  const rejectAll = (reason: string): void => {
    for (const [key, entry] of pending) {
      pending.delete(key);
      entry.reject(new DirijenError('INVALID_STATE', `${entry.label}: ${reason}`));
    }
  };

  const send = (payload: unknown): void => {
    if (closed) return;
    child.write(`${JSON.stringify(payload)}\n`);
  };

  const readLines = opts.lineReader ?? ((stream: ByteStream) => ctx.lines(stream));

  void (async () => {
    try {
      for await (const line of readLines(child.stdout)) {
        if (!line.trim()) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          ctx.log.debug({ msg: `${label} non-json stdout`, line });
          continue;
        }
        if (isRecord(parsed)) opts.onMessage(parsed);
      }
    } catch {
      /* pipe closed with the process */
    }
    rejectAll(`${label} exited`);
  })();

  void (async () => {
    try {
      for await (const line of ctx.lines(child.stderr)) {
        ctx.log.debug({ msg: `${label} stderr`, line });
      }
    } catch {
      /* pipe closed with the process */
    }
  })();

  return {
    send,

    request<T = unknown>(key: string, reqLabel: string, payload: unknown): Promise<T> {
      if (closed) {
        return Promise.reject(new DirijenError('INVALID_STATE', `${reqLabel}: ${label} is closed`));
      }
      return new Promise<T>((resolve, reject) => {
        pending.set(key, { label: reqLabel, resolve: resolve as (v: unknown) => void, reject });
        send(payload);
      });
    },

    resolvePending(key: string, value: unknown): boolean {
      const entry = pending.get(key);
      if (!entry) return false;
      pending.delete(key);
      entry.resolve(value);
      return true;
    },

    rejectPending(key: string, error: unknown): boolean {
      const entry = pending.get(key);
      if (!entry) return false;
      pending.delete(key);
      entry.reject(error);
      return true;
    },

    exited: child.exited,

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      rejectAll(`${label} closed`);
      child.end();
      if (opts.gracefulExitMs && opts.gracefulExitMs > 0) {
        await Promise.race([child.exited, ctx.sleep(opts.gracefulExitMs).catch(() => undefined)]);
      }
      await child.stop();
    },
  };
}

export interface CliExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type CliRunner = (
  cmd: string,
  args: readonly string[],
  opts?: {
    readonly cwd?: string;
    readonly env?: Record<string, string>;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  },
) => Promise<CliExecResult>;

async function readStreamText(stream: ByteStream): Promise<string> {
  const decoder = new TextDecoder('utf-8');
  let out = '';
  for await (const chunk of stream) {
    out += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
  }
  out += decoder.decode();
  return out;
}

/** Create a subprocess stdout/stderr capture helper routed through `AdapterCtx.spawn`. */
export function createCoreCliRunner(injectedCtx?: AdapterCtx): CliRunner {
  const ctx = injectedCtx ?? createCtx({ quiet: true });
  return async (cmd, args, opts = {}) => {
    opts.signal?.throwIfAborted();
    const controller = new AbortController();
    const timeoutMs = opts.timeoutMs ?? 3_000;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref();

    const onCallerAbort = (): void => {
      controller.abort(opts.signal?.reason);
    };
    opts.signal?.addEventListener('abort', onCallerAbort, { once: true });

    const child = ctx.spawn(cmd, [...args], {
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      signal: controller.signal,
    });
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        readStreamText(child.stdout),
        readStreamText(child.stderr),
        child.exited,
      ]);
      if (timedOut) {
        throw new DirijenError('ADAPTER_FAILED', `${cmd} timed out after ${timeoutMs}ms`);
      }
      if (opts.signal?.aborted) {
        opts.signal.throwIfAborted();
      }
      return { exitCode, stdout, stderr };
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onCallerAbort);
      await child.stop().catch(() => {});
    }
  };
}

/**
 * Shared JSONL stdio transport and subprocess capture helpers over `AdapterCtx`.
 *
 * Centralizes child spawning, line-framed JSON parsing, pending request
 * tracking with EOF failure propagation, stderr logging, and clean process-tree
 * shutdown so wrappers do not duplicate stdio plumbing.
 *
 * The public surface stays Promise/AsyncIterable based. Internally, pending
 * waits, timeouts, and child lifetimes are supervised by Effect so
 * close/interrupt paths cannot leave work behind.
 */

import { createCtx } from '@dirijen/platform';
import { resolveTimeoutMs } from '@dirijen/platform/timeouts';
import { type AdapterCtx, type ByteStream, DirijenError } from '@dirijen/protocol/adapter';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import { isRecord } from '../data/get.ts';
import { DEFAULT_TRANSPORT_LIMITS } from '../spec.ts';
import { createJsonRpcPendingRegistry, type JsonRpcFailureInfo } from './json-rpc-registry.ts';
import { captureProcess, spawnStdioProcess, startLineReader } from './stdio-process.ts';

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
  /** Optional time (ms) allowed for line-reader iterator cleanup on close. */
  readonly lineCleanupTimeoutMs?: number;
  /** Optional Effect clock; tests inject TestClock. */
  readonly clock?: Clock.Clock;
}

export interface JsonRpcRequestOptions {
  /** Fail and remove the pending entry if no response arrives in time. */
  readonly timeoutMs?: number;
  /** Abort waiting and remove the pending entry. */
  readonly signal?: AbortSignal;
}

export interface JsonRpcStdioTransport {
  send(payload: unknown): void;
  request<T = unknown>(
    key: string,
    label: string,
    payload: unknown,
    options?: JsonRpcRequestOptions,
  ): Promise<T>;
  resolvePending(key: string, value: unknown): boolean;
  rejectPending(key: string, error: unknown): boolean;
  /** False after close or once stdout EOF / child exit has latched. */
  isOpen(): boolean;
  readonly exited: Promise<number>;
  close(): Promise<void>;
}

/** Start a long-lived JSONL stdio child transport backed by `AdapterCtx`. */
export function startJsonRpcStdioTransport(opts: JsonRpcStdioOptions): JsonRpcStdioTransport {
  const { ctx, label } = opts;
  const spawned = spawnStdioProcess(ctx, {
    argv: opts.argv,
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    emptyArgvMessage: `${label} argv is empty`,
  });
  const { child } = spawned;

  const registry = createJsonRpcPendingRegistry({
    write: (payload) => {
      spawned.writeFrame(payload);
      void spawned.waitForDrain().catch((error) => {
        registry.latchClosed(
          `${label} stdin drain failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    },
    ...(opts.clock !== undefined ? { clock: opts.clock } : {}),
    makeError: (failure: JsonRpcFailureInfo): unknown => {
      const suffix =
        failure.kind === 'ended' && failure.exitCode !== undefined ? ` with code ${failure.exitCode}` : '';
      switch (failure.kind) {
        case 'timeout':
          return new DirijenError(
            'INVALID_STATE',
            `${failure.label}: no response within ${failure.timeoutMs}ms`,
          );
        case 'aborted':
          return new DirijenError('INVALID_STATE', `${failure.label}: request was aborted`);
        case 'closed':
          return new DirijenError(
            'INVALID_STATE',
            failure.atRequest === true
              ? `${failure.label}: ${label} is closed`
              : `${failure.label}: ${failure.reason ?? `${label} closed`}`,
          );
        case 'ended':
          return new DirijenError(
            'INVALID_STATE',
            failure.atRequest === true
              ? `${failure.label}: ${label} exited${suffix}`
              : `${failure.label}: ${failure.reason ?? `${label} exited`}`,
          );
      }
    },
  });

  const send = (payload: unknown): void => {
    if (!registry.isOpen()) return;
    spawned.writeFrame(payload);
  };

  const stdoutReader = startLineReader({
    ctx,
    stream: child.stdout,
    label,
    name: 'stdout',
    ...(opts.lineReader !== undefined ? { lineReader: opts.lineReader } : {}),
    ...(opts.lineCleanupTimeoutMs !== undefined ? { cleanupTimeoutMs: opts.lineCleanupTimeoutMs } : {}),
    onLine: (line) => {
      if (!line.trim()) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        ctx.log.debug({ msg: `${label} non-json stdout`, line });
        return;
      }
      if (!isRecord(parsed)) return;
      try {
        opts.onMessage(parsed);
      } catch (error) {
        // A message handler is consumer code. Letting it throw out of the reader
        // fiber would end stdout processing and reject every pending request; one
        // bad frame must not tear down the session.
        ctx.log.debug({ msg: `${label} onMessage handler failed`, error: String(error) });
      }
    },
    onEnd: () => registry.latchEnded(`${label} exited`),
  });

  const stderrReader = startLineReader({
    ctx,
    stream: child.stderr,
    label,
    name: 'stderr',
    ...(opts.lineCleanupTimeoutMs !== undefined ? { cleanupTimeoutMs: opts.lineCleanupTimeoutMs } : {}),
    onLine: (line) => {
      ctx.log.debug({ msg: `${label} stderr`, line });
    },
  });

  void child.exited.then(
    (code) => registry.latchEnded(`${label} exited with code ${code}`, code),
    () => registry.latchEnded(`${label} exited`),
  );

  const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
  const runPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
    effectContext === undefined ? Effect.runPromise(effect) : Effect.runPromiseWith(effectContext)(effect);

  let closed = false;
  let closing: Promise<void> | undefined;

  return {
    send,

    request<T = unknown>(
      key: string,
      reqLabel: string,
      payload: unknown,
      requestOpts?: JsonRpcRequestOptions,
    ): Promise<T> {
      const timeoutMs = requestOpts?.timeoutMs;
      return registry.request<T>(key, reqLabel, payload, {
        ...(timeoutMs !== undefined && timeoutMs > 0 ? { timeoutMs } : {}),
        ...(requestOpts?.signal !== undefined ? { signal: requestOpts.signal } : {}),
      });
    },

    resolvePending: (key, value) => registry.resolvePending(key, value),
    rejectPending: (key, error) => registry.rejectPending(key, error),
    isOpen: () => !closed && registry.isOpen(),
    exited: child.exited,

    close(): Promise<void> {
      if (closing !== undefined) return closing;
      closing = (async () => {
        closed = true;
        registry.latchClosed(`${label} closed`);
        try {
          await spawned.waitForDrain();
          child.end();
          const gracefulExitMs = opts.gracefulExitMs;
          if (gracefulExitMs !== undefined && gracefulExitMs > 0) {
            await runPromise(
              Effect.promise(() => child.exited).pipe(
                Effect.timeoutOption(Duration.millis(gracefulExitMs)),
                Effect.asVoid,
              ),
            ).catch((error: unknown) => {
              ctx.log.debug({ msg: `${label} graceful exit wait failed`, error: String(error) });
            });
          }
        } finally {
          try {
            await child.stop();
          } catch (error) {
            ctx.log.error({ msg: `${label} child stop failed`, error: String(error) });
          }
          try {
            await Promise.all([stdoutReader.close(), stderrReader.close()]);
          } catch (error) {
            ctx.log.error({ msg: `${label} reader scope close failed`, error: String(error) });
          }
        }
      })();
      return closing;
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

export interface CoreCliRunnerOptions {
  readonly timeoutMs?: number;
  readonly maxChars?: number;
  readonly killGraceMs?: number;
  readonly lineCleanupTimeoutMs?: number;
}

/** Create a subprocess stdout/stderr capture helper routed through `AdapterCtx.spawn`. */
export function createCoreCliRunner(injectedCtx?: AdapterCtx, options: CoreCliRunnerOptions = {}): CliRunner {
  const ctx = injectedCtx ?? createCtx({ quiet: true });
  return async (cmd, args, opts = {}) => {
    opts.signal?.throwIfAborted();
    const timeoutMs = resolveTimeoutMs(
      opts.timeoutMs,
      resolveTimeoutMs(options.timeoutMs, DEFAULT_TRANSPORT_LIMITS.cliTimeoutMs),
    );
    const result = await captureProcess(ctx, {
      argv: [cmd, ...args],
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      ...(options.maxChars !== undefined ? { maxChars: options.maxChars } : {}),
      ...(options.killGraceMs !== undefined ? { killGraceMs: options.killGraceMs } : {}),
      ...(options.lineCleanupTimeoutMs !== undefined
        ? { lineCleanupTimeoutMs: options.lineCleanupTimeoutMs }
        : {}),
      timeoutMs,
      capture: 'raw',
      label: 'cli',
    });
    if (result.timedOut) {
      throw new DirijenError('ADAPTER_FAILED', `${cmd} timed out after ${timeoutMs}ms`);
    }
    if (opts.signal?.aborted) {
      throw opts.signal.reason ?? new Error(`${cmd} was aborted`);
    }
    if (result.aborted) {
      throw new Error(`${cmd} was aborted`);
    }
    return {
      exitCode: result.exitCode ?? -1,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  };
}

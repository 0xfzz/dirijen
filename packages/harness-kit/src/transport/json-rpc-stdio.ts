/**
 * Shared JSONL stdio transport and subprocess capture helpers over `AdapterCtx`.
 *
 * Centralizes child spawning, line-framed JSON parsing, pending request
 * tracking with EOF failure propagation, stderr logging, and clean process-tree
 * shutdown so wrappers do not duplicate stdio plumbing.
 *
 * The public surface stays Promise/AsyncIterable based. Internally, reader
 * loops, pending waits, timeouts, and child lifetimes are supervised by Effect
 * scopes so close/interrupt paths cannot leave work behind.
 */

import { createCtx } from '@dirijen/platform';
import { type AdapterCtx, type ByteStream, type Child, DirijenError } from '@dirijen/protocol/adapter';
import { Cause, Clock, Context, Deferred, Duration, Effect, Exit, Fiber, Scope } from 'effect';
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

interface PendingEntry {
  readonly label: string;
  readonly deferred: Deferred.Deferred<unknown, unknown>;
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
  const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
  const runPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
    effectContext === undefined ? Effect.runPromise(effect) : Effect.runPromiseWith(effectContext)(effect);
  const readerScope = Scope.makeUnsafe();
  const readerFibers: Fiber.Fiber<void>[] = [];
  let closed = false;
  // EOF/exit is distinct from `close`: the transport can no longer answer a
  // request, but `close()` must still stop the child/readers instead of
  // returning early as if cleanup had already happened.
  let ended = false;
  let exitCode: number | undefined;

  const rejectAll = (reason: string): void => {
    for (const [key, entry] of pending) {
      pending.delete(key);
      Deferred.doneUnsafe(
        entry.deferred,
        Effect.fail(new DirijenError('INVALID_STATE', `${entry.label}: ${reason}`)),
      );
    }
  };

  const markEnded = (reason: string, code?: number): void => {
    ended = true;
    if (code !== undefined) exitCode = code;
    rejectAll(reason);
  };

  const send = (payload: unknown): void => {
    if (closed || ended) return;
    child.write(`${JSON.stringify(payload)}\n`);
  };

  const startReader = (name: string, program: Effect.Effect<void, unknown>): void => {
    const fiber = Effect.runFork(
      program.pipe(
        Effect.catchCause((cause) => {
          if (!Cause.hasInterruptsOnly(cause)) {
            ctx.log.debug({
              msg: `${label} ${name} reader failed`,
              error: String(Cause.squash(cause)),
            });
          }
          return Effect.void;
        }),
      ),
    );
    readerFibers.push(fiber);
    Effect.runSync(Scope.addFinalizer(readerScope, Fiber.interrupt(fiber)));
  };

  const readIterator = (
    source: AsyncIterable<string>,
    onLine: (line: string) => void,
  ): Effect.Effect<void, unknown> => {
    let iterator: AsyncIterator<string> | undefined;
    return Effect.gen(function* () {
      iterator = source[Symbol.asyncIterator]();
      const activeIterator = iterator;
      for (;;) {
        const result = yield* Effect.tryPromise({
          try: () => activeIterator.next(),
          catch: (error) => error,
        });
        if (result.done) return;
        yield* Effect.sync(() => onLine(result.value));
      }
    }).pipe(
      Effect.ensuring(
        Effect.promise(() =>
          Promise.resolve(iterator?.return?.()).then(
            () => undefined,
            (error: unknown) => {
              ctx.log.debug({
                msg: `${label} line iterator cleanup failed`,
                error: String(error),
              });
            },
          ),
        ).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(50),
            orElse: () =>
              Effect.sync(() => {
                ctx.log.debug({ msg: `${label} line iterator cleanup timed out` });
              }),
          }),
          Effect.asVoid,
        ),
      ),
    );
  };

  const stdoutSource = (opts.lineReader ?? ((stream: ByteStream) => ctx.lines(stream)))(child.stdout);
  startReader(
    'stdout',
    readIterator(stdoutSource, (line) => {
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
    }).pipe(Effect.ensuring(Effect.sync(() => markEnded(`${label} exited`)))),
  );
  void child.exited.then(
    (code) => markEnded(`${label} exited with code ${code}`, code),
    () => markEnded(`${label} exited`),
  );
  startReader(
    'stderr',
    readIterator(ctx.lines(child.stderr), (line) => {
      ctx.log.debug({ msg: `${label} stderr`, line });
    }),
  );

  return {
    send,

    request<T = unknown>(
      key: string,
      reqLabel: string,
      payload: unknown,
      requestOpts?: JsonRpcRequestOptions,
    ): Promise<T> {
      if (closed) {
        return Promise.reject(new DirijenError('INVALID_STATE', `${reqLabel}: ${label} is closed`));
      }
      if (ended) {
        const suffix = exitCode === undefined ? '' : ` with code ${exitCode}`;
        return Promise.reject(new DirijenError('INVALID_STATE', `${reqLabel}: ${label} exited${suffix}`));
      }
      const signal = requestOpts?.signal;
      if (signal?.aborted) {
        return Promise.reject(new DirijenError('INVALID_STATE', `${reqLabel}: request was aborted`));
      }
      const deferred = Deferred.makeUnsafe<unknown, unknown>();
      pending.set(key, { label: reqLabel, deferred });
      let wait: Effect.Effect<unknown, unknown> = Deferred.await(deferred);
      if (signal !== undefined) {
        wait = Effect.raceFirst(
          wait,
          Effect.callback<never, unknown>((resume) => {
            const onAbort = (): void => {
              resume(Effect.fail(new DirijenError('INVALID_STATE', `${reqLabel}: request was aborted`)));
            };
            signal.addEventListener('abort', onAbort, { once: true });
            return Effect.sync(() => signal.removeEventListener('abort', onAbort));
          }),
        );
      }
      if (requestOpts?.timeoutMs !== undefined && requestOpts.timeoutMs > 0) {
        wait = wait.pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(requestOpts.timeoutMs),
            orElse: () =>
              Effect.fail(
                new DirijenError(
                  'INVALID_STATE',
                  `${reqLabel}: no response within ${requestOpts.timeoutMs}ms`,
                ),
              ),
          }),
        );
      }
      const cleanup = Effect.sync(() => {
        if (pending.get(key)?.deferred === deferred) pending.delete(key);
      });
      try {
        send(payload);
      } catch (error) {
        if (pending.get(key)?.deferred === deferred) pending.delete(key);
        throw error;
      }
      const promise = runPromise(wait.pipe(Effect.ensuring(cleanup))) as Promise<T>;
      // Keep rejection observability with the caller while preventing an
      // unhandled-rejection event if close/timeout settles before the caller awaits.
      void promise.catch(() => undefined);
      return promise;
    },

    resolvePending(key: string, value: unknown): boolean {
      const entry = pending.get(key);
      if (!entry) return false;
      pending.delete(key);
      Deferred.doneUnsafe(entry.deferred, Effect.succeed(value));
      return true;
    },

    rejectPending(key: string, error: unknown): boolean {
      const entry = pending.get(key);
      if (!entry) return false;
      pending.delete(key);
      Deferred.doneUnsafe(entry.deferred, Effect.fail(error));
      return true;
    },

    isOpen: () => !closed && !ended,

    exited: child.exited,

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      rejectAll(`${label} closed`);
      try {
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
          await runPromise(Scope.close(readerScope, Exit.void));
        } catch (error) {
          ctx.log.error({ msg: `${label} reader scope close failed`, error: String(error) });
        }
        readerFibers.length = 0;
      }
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
    const timeoutMs = opts.timeoutMs ?? 3_000;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal !== undefined ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
    const program = Effect.gen(function* () {
      const child = yield* Effect.acquireRelease(
        Effect.sync(() =>
          ctx.spawn(cmd, [...args], {
            ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
            ...(opts.env !== undefined ? { env: opts.env } : {}),
            signal,
          }),
        ),
        (spawned) =>
          Effect.promise(() => spawned.stop()).pipe(
            Effect.asVoid,
            Effect.catchCause((cause) => {
              if (!Cause.hasInterruptsOnly(cause)) {
                ctx.log.debug({ msg: `${cmd} child stop failed`, error: String(Cause.squash(cause)) });
              }
              return Effect.void;
            }),
          ),
      );
      const [stdout, stderr, exitCode] = yield* Effect.promise(() =>
        Promise.all([readStreamText(child.stdout), readStreamText(child.stderr), child.exited]),
      ).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(timeoutMs),
          orElse: () =>
            Effect.fail(new DirijenError('ADAPTER_FAILED', `${cmd} timed out after ${timeoutMs}ms`)),
        }),
      );
      if (timeoutSignal.aborted) {
        return yield* Effect.fail(
          new DirijenError('ADAPTER_FAILED', `${cmd} timed out after ${timeoutMs}ms`),
        );
      }
      if (opts.signal?.aborted) {
        return yield* Effect.fail(opts.signal.reason ?? new Error(`${cmd} was aborted`));
      }
      return { exitCode, stdout, stderr };
    });
    return Effect.runPromise(Effect.scoped(program));
  };
}

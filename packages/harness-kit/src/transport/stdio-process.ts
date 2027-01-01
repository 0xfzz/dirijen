/**
 * Shared subprocess and line-pump primitives for stdio transports.
 *
 * One implementation of spawn env parity (`PWD` synced to a non-empty cwd),
 * newline framing, stderr draining, and supervised line reading is shared by
 * harness-kit's JSON-RPC transport, ACP's process transport, and exec's child
 * transport. Callers inject the `AdapterCtx` (spawn/lines/log) and optional
 * clock so tests use fakes and no OS globals leak into the transports.
 */

import { resolveTimeoutMs } from '@dirijen/platform/timeouts';
import type { AdapterCtx, ByteStream, Child, SpawnOpts } from '@dirijen/protocol/adapter';
import { DirijenError, withSyncedPwd } from '@dirijen/protocol/adapter';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import type * as FiberType from 'effect/Fiber';
import * as Fiber from 'effect/Fiber';
import { DEFAULT_TRANSPORT_LIMITS } from '../spec.ts';

/**
 * Keep `PWD` in sync with a non-empty `cwd`.
 *
 * Delegates to the protocol helper shared with the platform spawn binding so
 * every stdio transport passes identical env to `ctx.spawn`.
 */
export function syncSpawnEnv(
  cwd: string | undefined,
  env: Record<string, string> | undefined,
): Record<string, string> | undefined {
  return withSyncedPwd(env, cwd);
}

/** Build spawn options with shared `PWD` env sync; absent fields stay absent. */
export function spawnOptionsFor(opts: {
  readonly cwd?: string | undefined;
  readonly env?: Record<string, string> | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly stdio?: SpawnOpts['stdio'];
  readonly killGraceMs?: number;
}): SpawnOpts {
  const env = syncSpawnEnv(opts.cwd, opts.env);
  return {
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.stdio !== undefined ? { stdio: opts.stdio } : {}),
    ...(opts.killGraceMs !== undefined ? { killGraceMs: opts.killGraceMs } : {}),
  };
}

export interface StdioSpawnOptions {
  readonly argv: readonly string[];
  readonly cwd?: string | undefined;
  readonly env?: Record<string, string> | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly stdio?: SpawnOpts['stdio'];
  readonly killGraceMs?: number;
  /** Message used when `argv` is empty or its first element is blank. */
  readonly emptyArgvMessage?: string | undefined;
  /** Drain stderr line by line into this callback (errors are swallowed). */
  readonly onStderr?: ((line: string) => void) | undefined;
  readonly maxFrameBytes?: number | undefined;
  readonly onStderrError?: ((error: unknown) => void) | undefined;
}

export interface SpawnedStdioProcess {
  readonly command: string;
  readonly child: Child;
  readonly stderrDone: Promise<void>;
  /** Append one newline when missing and write to the child's stdin. */
  writeLine(data: string): void;
  /** Serialize one JSON payload as a single LF-terminated line. */
  writeFrame(payload: unknown): void;
  /** Wait for writes that reported backpressure or reject their transport failure. */
  waitForDrain(): Promise<void>;
}

type SpawnCtx = Pick<AdapterCtx, 'spawn' | 'lines'>;

/**
 * Spawn a stdio child through the injected `AdapterCtx` with shared env/PWD
 * sync, newline framing, and optional stderr line draining.
 */
export function spawnStdioProcess(ctx: SpawnCtx, opts: StdioSpawnOptions): SpawnedStdioProcess {
  const [command, ...args] = opts.argv;
  if (!command) {
    throw new DirijenError('ADAPTER_INVALID', opts.emptyArgvMessage ?? 'argv is empty');
  }
  const child = ctx.spawn(command, [...args], spawnOptionsFor(opts));
  const maxFrameBytes = opts.maxFrameBytes ?? 1_048_576;
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1) {
    throw new RangeError('maxFrameBytes must be a positive integer');
  }
  let pendingDrain: Promise<void> | undefined;
  const writeLine = (data: string): void => {
    const accepted = child.write(data.endsWith('\n') ? data : `${data}\n`);
    if (accepted) return;
    pendingDrain =
      child.drain?.() ??
      Promise.reject(new DirijenError('INVALID_STATE', 'child reported backpressure without a drain signal'));
    // Attach an observer immediately; request/close paths still receive the same rejection.
    void pendingDrain.catch(() => undefined);
  };
  const stderrDone =
    opts.onStderr === undefined
      ? Promise.resolve()
      : (async () => {
          try {
            for await (const line of ctx.lines(child.stderr)) opts.onStderr?.(line);
          } catch (error) {
            opts.onStderrError?.(error);
          }
        })();

  return {
    command,
    child,
    stderrDone,
    writeLine,
    writeFrame: (payload) => {
      const frame = JSON.stringify(payload);
      if (new TextEncoder().encode(frame).byteLength > maxFrameBytes) {
        throw new DirijenError('ADAPTER_INVALID', `stdio frame exceeds ${maxFrameBytes} UTF-8 bytes`);
      }
      writeLine(frame);
    },
    async waitForDrain() {
      await pendingDrain;
    },
  };
}

export interface LineReaderOptions {
  readonly ctx: Pick<AdapterCtx, 'lines'> & Partial<Pick<AdapterCtx, 'log'>>;
  readonly stream: ByteStream;
  readonly label: string;
  readonly name: string;
  /** Override stdout line framing; defaults to `ctx.lines`. */
  readonly lineReader?: ((stream: ByteStream) => AsyncIterable<string>) | undefined;
  /** Timeout for releasing the line iterator on close (ms, default 50). */
  readonly cleanupTimeoutMs?: number | undefined;
  /** Handle one line; a thrown/rejected handler ends the reader. */
  readonly onLine: (line: string) => void | Promise<void>;
  /** Called once when the reader ends (EOF, error, or close). */
  readonly onEnd?: (() => void) | undefined;
  /** Called on non-interrupt reader failures; defaults to debug logging when available. */
  readonly onError?: ((error: unknown) => void) | undefined;
}

export interface LineReaderHandle {
  /** Resolves when the reader loop ends. */
  readonly done: Promise<void>;
  /** Interrupt the reader and wait for its cleanup/finalizers. */
  close(): Promise<void>;
}

/** Supervised Effect-based line reader shared by stdio transports. */
export function startLineReader(opts: LineReaderOptions): LineReaderHandle {
  const log = opts.ctx.log;
  const reportError = (error: unknown): void => {
    if (opts.onError !== undefined) {
      opts.onError(error);
    } else if (log !== undefined) {
      log.debug({ msg: `${opts.label} ${opts.name} reader failed`, error: String(error) });
    }
  };
  const source = (opts.lineReader ?? ((stream: ByteStream) => opts.ctx.lines(stream)))(opts.stream);
  let iterator: AsyncIterator<string> | undefined;
  const program = Effect.gen(function* () {
    iterator = source[Symbol.asyncIterator]();
    const activeIterator = iterator;
    for (;;) {
      const result = yield* Effect.tryPromise({
        try: () => activeIterator.next(),
        catch: (error) => error,
      });
      if (result.done) return;
      const handled = opts.onLine(result.value);
      if (handled !== undefined) {
        yield* Effect.tryPromise({
          try: () => Promise.resolve(handled),
          catch: (error) => error,
        });
      }
    }
  }).pipe(
    Effect.catchCause((cause) => {
      if (!Cause.hasInterruptsOnly(cause)) reportError(Cause.squash(cause));
      return Effect.void;
    }),
    Effect.ensuring(
      Effect.promise(() =>
        Promise.resolve(iterator?.return?.()).then(
          () => undefined,
          (error: unknown) => {
            if (log !== undefined) {
              log.debug({ msg: `${opts.label} line iterator cleanup failed`, error: String(error) });
            }
          },
        ),
      ).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(
            resolveTimeoutMs(opts.cleanupTimeoutMs, DEFAULT_TRANSPORT_LIMITS.lineCleanupTimeoutMs),
          ),
          orElse: () =>
            Effect.sync(() => {
              log?.debug({ msg: `${opts.label} line iterator cleanup timed out` });
            }),
        }),
        Effect.asVoid,
      ),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        opts.onEnd?.();
      }),
    ),
  );

  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const wrapped = program.pipe(Effect.ensuring(Effect.sync(() => resolveDone())));
  const fiber: FiberType.Fiber<void> = Effect.runFork(wrapped);
  let closing: Promise<void> | undefined;
  return {
    done,
    close() {
      closing ??= Effect.runPromise(Fiber.interrupt(fiber)).then(
        () => undefined,
        () => undefined,
      );
      return closing;
    },
  };
}

export interface CaptureProcessOptions {
  readonly argv: readonly string[];
  readonly cwd?: string | undefined;
  readonly env?: Record<string, string> | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  /** Write this payload to stdin before closing it (when `closeStdin` is true). */
  readonly stdin?: string | undefined;
  readonly closeStdin?: boolean | undefined;
  /** `raw` preserves stream text; `lines` joins decoded lines with LF (default). */
  readonly capture?: 'raw' | 'lines' | undefined;
  /** Capture stderr too (default true). */
  readonly captureStderr?: boolean | undefined;
  /** Merge stderr lines into stdout under one shared character cap. */
  readonly mergeStreams?: boolean | undefined;
  /** stdio mode forwarded to `ctx.spawn`; defaults to the platform's pipe default. */
  readonly stdio?: SpawnOpts['stdio'];
  /** Grace period forwarded to `ctx.spawn` for tree termination escalation. */
  readonly killGraceMs?: number | undefined;
  /** Timeout for releasing line iterators on stop (ms). */
  readonly lineCleanupTimeoutMs?: number | undefined;
  /** Stop appending captured text once a stream (or merged output) reaches this length. */
  readonly maxChars?: number | undefined;
  /** Wait for stdout/stderr EOF and child exit (default true). */
  readonly waitForExit?: boolean | undefined;
  readonly emptyArgvMessage?: string | undefined;
  readonly label?: string | undefined;
  readonly onReadError?: ((stream: 'stdout' | 'stderr', error: unknown) => void) | undefined;
}

export interface CaptureProcessResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | undefined;
  readonly timedOut: boolean;
  readonly aborted: boolean;
}

type CaptureCtx = Pick<AdapterCtx, 'spawn' | 'lines'> & Partial<Pick<AdapterCtx, 'log'>>;

/**
 * Capture a child process's output with shared spawn/PWD/env, line framing,
 * timeout/abort signals, and exactly-once tree cleanup.
 *
 * This is the one capture pipeline behind probe commands/login and
 * `createCoreCliRunner`; callers choose line-based or raw text aggregation.
 */
export async function captureProcess(
  ctx: CaptureCtx,
  opts: CaptureProcessOptions,
): Promise<CaptureProcessResult> {
  if (opts.signal?.aborted) {
    return { stdout: '', stderr: '', exitCode: undefined, timedOut: false, aborted: true };
  }

  const controller = new AbortController();
  const parentSignal = opts.signal;
  const onParentAbort = (): void => {
    if (!controller.signal.aborted) controller.abort(parentSignal?.reason);
  };
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  let timedOut = false;
  const timeoutMs = opts.timeoutMs;
  const hasTimeout = timeoutMs !== undefined && timeoutMs > 0;
  const timer =
    hasTimeout && timeoutMs !== undefined
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new Error(`process timed out after ${timeoutMs}ms`));
        }, timeoutMs)
      : undefined;
  const signalForwarded = hasTimeout || parentSignal !== undefined;

  let spawned: SpawnedStdioProcess;
  try {
    spawned = spawnStdioProcess(ctx, {
      argv: opts.argv,
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      ...(signalForwarded ? { signal: controller.signal } : {}),
      ...(opts.stdio !== undefined ? { stdio: opts.stdio } : {}),
      ...(opts.killGraceMs !== undefined ? { killGraceMs: opts.killGraceMs } : {}),
      ...(opts.emptyArgvMessage !== undefined ? { emptyArgvMessage: opts.emptyArgvMessage } : {}),
    });
  } catch (error) {
    if (timer !== undefined) clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
    throw error;
  }

  const { child } = spawned;
  if (opts.stdin !== undefined) child.write(opts.stdin);
  if (opts.closeStdin === true) child.end();

  const captureStderr = opts.captureStderr !== false;
  const captureMode = opts.capture ?? 'lines';
  const maxChars = opts.maxChars;
  const merge = opts.mergeStreams === true;
  let stdout = '';
  let stderr = '';

  const append = (stream: 'stdout' | 'stderr', text: string): void => {
    if (text === '') return;
    const target = merge ? 'stdout' : stream;
    if (target === 'stdout') {
      if (maxChars === undefined || stdout.length < maxChars) stdout += text;
    } else if (maxChars === undefined || stderr.length < maxChars) {
      stderr += text;
    }
  };

  let stdoutDone: Promise<void>;
  let stderrDone: Promise<void> | undefined;
  let closeReaders: (() => Promise<void>) | undefined;

  if (captureMode === 'raw') {
    const readRaw = async (stream: 'stdout' | 'stderr', byteStream: ByteStream): Promise<void> => {
      const decoder = new TextDecoder('utf-8');
      try {
        for await (const chunk of byteStream) {
          append(stream, typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));
        }
        append(stream, decoder.decode());
      } catch (error) {
        opts.onReadError?.(stream, error);
      }
    };
    stdoutDone = readRaw('stdout', child.stdout);
    stderrDone = captureStderr ? readRaw('stderr', child.stderr) : undefined;
  } else {
    const lineCtx = ctx.log !== undefined ? { lines: ctx.lines, log: ctx.log } : { lines: ctx.lines };
    const readerFor = (stream: 'stdout' | 'stderr', byteStream: ByteStream) =>
      startLineReader({
        ctx: lineCtx,
        stream: byteStream,
        label: opts.label ?? 'process',
        name: stream,
        ...(opts.lineCleanupTimeoutMs !== undefined ? { cleanupTimeoutMs: opts.lineCleanupTimeoutMs } : {}),
        onLine: (line) => {
          append(stream, `${line}\n`);
        },
        ...(opts.onReadError !== undefined
          ? { onError: (error: unknown) => opts.onReadError?.(stream, error) }
          : {}),
      });
    const stdoutReader = readerFor('stdout', child.stdout);
    const stderrReader = captureStderr ? readerFor('stderr', child.stderr) : undefined;
    stdoutDone = stdoutReader.done;
    stderrDone = stderrReader?.done;
    closeReaders = async () => {
      await Promise.all([
        stdoutReader.close(),
        ...(stderrReader !== undefined ? [stderrReader.close()] : []),
      ]);
    };
  }

  let exitCode: number | undefined;
  const exitPromise = child.exited.then((code) => {
    exitCode = code;
    return code;
  });
  if (opts.waitForExit === false) void exitPromise.catch(() => undefined);
  const work =
    opts.waitForExit === false
      ? stdoutDone
      : Promise.all([stdoutDone, ...(stderrDone !== undefined ? [stderrDone] : []), exitPromise]).then(
          () => undefined,
        );

  let failure: unknown;
  let failureFlag = false;
  let aborted = false;
  try {
    const outcome = await Promise.race([
      work.then(
        () => 'done' as const,
        (error: unknown) => {
          failure = error;
          failureFlag = true;
          return 'error' as const;
        },
      ),
      new Promise<'abort'>((resolve) => {
        if (controller.signal.aborted) resolve('abort');
        else controller.signal.addEventListener('abort', () => resolve('abort'), { once: true });
      }),
    ]);
    if (outcome === 'abort') aborted = true;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
    try {
      await child.stop();
    } catch (error) {
      ctx.log?.debug({ msg: `${opts.label ?? 'process'} child stop failed`, error: String(error) });
    }
    if (aborted || timedOut) {
      try {
        await closeReaders?.();
      } catch (error) {
        ctx.log?.debug({
          msg: `${opts.label ?? 'process'} reader cleanup failed`,
          error: String(error),
        });
      }
    }
  }

  if (failureFlag) throw failure;
  return {
    stdout,
    stderr,
    exitCode,
    timedOut,
    aborted: parentSignal?.aborted === true,
  };
}

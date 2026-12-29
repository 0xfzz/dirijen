/**
 * The exec transport — the imperative shell (ch. 7 §8.5, §8.13).
 *
 * This is the one place that owns a process, a clock and a signal. Everything it
 * yields comes from a **pure** mapper, so an adapter's logic stays deterministic
 * and replayable from a recorded fixture.
 *
 * Two properties are load-bearing:
 *   - **Backpressure** is inherited from `AsyncIterable`: a slow consumer
 *     suspends this generator, so we cannot buffer an agent's output unboundedly.
 *   - **Deterministic cleanup**: the `finally` reaps the child even when the
 *     consumer breaks out of the loop early.
 */
import type { AdapterCtx, AgentEvent } from '@dirijen/protocol/adapter';
import { type LineMapper, safeMapLine, spawnExecChild } from './spawn-exec.ts';

export interface ExecOptions {
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Written to the child's stdin at start, if any. */
  stdinPayload?: string;
  /**
   * Keep stdin open after the payload.
   *
   * Required for a structured attention channel: the harness asks on stdout and
   * we answer on stdin, so closing it would make the question unanswerable. It is
   * then closed when the TURN ends, not when the payload is written: a harness
   * reading a stream-json channel keeps waiting for more input after `result` and
   * never exits on its own (measured on a real CLI).
   */
  keepStdinOpen?: boolean;
  signal?: AbortSignal;
  /** Optional grace period forwarded to ctx.spawn tree termination. */
  killGraceMs?: number;
  /**
   * Map one output line to zero or more events. May `await` attention — which is
   * exactly how the intercept path blocks a turn without blocking the process.
   */
  mapLine: LineMapper;
  /** stderr is diagnostic only. Never parsed into events. */
  onStderr?: (line: string) => void;
}

/**
 * A process that ended without reporting a turn end either finished (exit 0) or
 * died. Dying is `error`, the one stop reason that leaves the session `errored`.
 */
const exitStopReason = (code: number): string => (code === 0 ? 'end_turn' : 'error');

export async function* runExec(ctx: AdapterCtx, opts: ExecOptions): AsyncIterable<AgentEvent> {
  const { command, child, stderrDone, writeLine } = spawnExecChild(ctx, {
    argv: opts.argv,
    cwd: opts.cwd,
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.killGraceMs !== undefined ? { killGraceMs: opts.killGraceMs } : {}),
    ...(opts.onStderr !== undefined ? { onStderr: opts.onStderr } : {}),
  });

  let sawTurnEnd = false;
  let exited = false;

  const reply = (data: string): void => {
    if (!exited) writeLine(data);
  };

  if (opts.stdinPayload !== undefined) child.write(opts.stdinPayload);
  if (!opts.keepStdinOpen) child.end();

  let streamFailure: unknown;
  try {
    for await (const line of ctx.lines(child.stdout)) {
      opts.signal?.throwIfAborted();
      if (!line.trim()) continue;

      const events = await safeMapLine(opts.mapLine, line, reply);
      for (const event of events) {
        if (event.type === 'turn.completed') {
          sawTurnEnd = true;
          if (opts.keepStdinOpen) child.end();
        }
        yield event;
      }
    }
  } catch (error) {
    streamFailure = error;
  } finally {
    exited = true;
    await child.stop();
    void stderrDone;
  }

  if (streamFailure !== undefined && child.exitError === undefined) throw streamFailure;
  const code = await child.exited;
  if (!sawTurnEnd) {
    if (child.exitError !== undefined) {
      yield {
        type: 'error',
        message: `${command} failed to start: ${child.exitError.message}`,
        code: child.exitError.code ?? 'SPAWN_ERROR',
      };
    } else if (code !== 0) {
      yield { type: 'error', message: `${command} exited with ${code}`, code: 'EXIT_NONZERO' };
    }
    yield { type: 'turn.completed', stopReason: exitStopReason(code) };
  }
}

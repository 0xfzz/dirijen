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
import type { AgentEvent } from '../contract/events.ts';
import type { CoreCtx } from '../core/ctx.ts';
import { DirijenError } from '../core/errors.ts';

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
  /**
   * Map one output line to zero or more events. May `await` attention — which is
   * exactly how the intercept path blocks a turn without blocking the process.
   */
  mapLine: (line: string, reply: (data: string) => void) => Promise<AgentEvent[]> | AgentEvent[];
  /** stderr is diagnostic only. Never parsed into events. */
  onStderr?: (line: string) => void;
}

/** The last resort when a harness dies without saying why. */
/**
 * A process that ended without reporting a turn end either finished (exit 0) or
 * died. Dying is `error`, the one stop reason that leaves the session `errored`:
 * a bespoke `exit_9` would be read as a normal ending and look like success.
 */
const exitStopReason = (code: number): string => (code === 0 ? 'end_turn' : 'error');

export async function* runExec(ctx: CoreCtx, opts: ExecOptions): AsyncIterable<AgentEvent> {
  const [command, ...args] = opts.argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', 'launch.argv is empty');

  // `spawn(cwd:)` moves the child but does NOT update the inherited `PWD` env
  // var, which a shell leaves pointing at OUR directory. Harnesses that resolve
  // their project root from `PWD` (some do) then read the wrong directory
  // — found by driving the real CLI, invisible to fixture replay (ch. 2 §2.4).
  const env = opts.cwd ? { ...opts.env, PWD: opts.cwd } : opts.env;

  const child = ctx.spawn(command, args, {
    cwd: opts.cwd,
    env,
    signal: opts.signal,
  });

  let sawTurnEnd = false;
  let exited = false;

  // stderr is drained concurrently and never blocks the event stream.
  const stderrDone = (async () => {
    if (!opts.onStderr) return;
    try {
      for await (const line of ctx.lines(child.stderr)) opts.onStderr(line);
    } catch {
      /* the pipe closed with the process */
    }
  })();

  const reply = (data: string): void => {
    if (exited) return;
    child.write(data.endsWith('\n') ? data : `${data}\n`);
  };

  if (opts.stdinPayload !== undefined) {
    child.write(opts.stdinPayload);
    if (!opts.keepStdinOpen) child.end();
  } else if (!opts.keepStdinOpen) {
    child.end();
  }

  try {
    for await (const line of ctx.lines(child.stdout)) {
      // Honoured in the loop body, not just at the start (ch. 7 §8.7).
      opts.signal?.throwIfAborted();
      if (!line.trim()) continue;

      let events: AgentEvent[];
      try {
        events = await opts.mapLine(line, reply);
      } catch (error) {
        // A mapper that throws would lose the line. Never drop output.
        yield {
          type: 'raw',
          transport: 'exec',
          payload: { unmappable: line, error: String(error) },
        };
        continue;
      }

      for (const event of events) {
        if (event.type === 'turn.completed') {
          sawTurnEnd = true;
          // The turn is over, so the channel has nothing left to answer. A
          // stream-json harness would otherwise wait on stdin forever instead of
          // exiting, and the session would hang until its timeout.
          if (opts.keepStdinOpen) child.end();
        }
        yield event;
      }
    }
  } finally {
    exited = true;
    // Stop the whole process tree (SIGTERM, then SIGKILL after a grace period)
    // and WAIT for it — a harness's shells and MCP servers must not outlive it.
    // Idempotent and fast when the child already exited on its own.
    await child.stop();
    void stderrDone;
  }

  const code = await child.exited;
  if (!sawTurnEnd) {
    if (code !== 0) {
      yield { type: 'error', message: `${command} exited with ${code}`, code: 'EXIT_NONZERO' };
    }
    yield { type: 'turn.completed', stopReason: exitStopReason(code) };
  }
}

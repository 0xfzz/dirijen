/**
 * A long-lived exec process — the transport under a session that outlives one turn.
 *
 * `runExec` owns a process for one turn and reaps it when the turn ends. This owns
 * one process for many turns: it writes frames on stdin when asked, and hands out
 * stdout lines one at a time, so the session can read up to the end of each turn.
 *
 * Same contract as `runExec`: one process, the whole tree stopped on `stop()`, and
 * stderr drained concurrently so a noisy harness cannot stall on a full pipe.
 */
import type { CoreCtx } from '../core/ctx.ts';
import { DirijenError } from '../core/errors.ts';

export interface ExecProcessOptions {
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  /** stderr is diagnostic only, never parsed into events. */
  onStderr?: (line: string) => void;
}

export interface ExecProcess {
  /** Resolves with the exit code once the process has ended. */
  readonly exited: Promise<number>;
  /** The next stdout line, or `null` once the process has ended. */
  next(): Promise<string | null>;
  /** Write one frame. A trailing newline is added when it is missing. */
  write(data: string): void;
  /** Close stdin, then stop the whole tree and wait for it. Idempotent. */
  stop(): Promise<number>;
}

export function openExecProcess(ctx: CoreCtx, opts: ExecProcessOptions): ExecProcess {
  const [command, ...args] = opts.argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', 'launch.argv is empty');

  // Same as `runExec`: a shell leaves PWD pointing at our directory, so set it.
  const env = opts.cwd ? { ...opts.env, PWD: opts.cwd } : opts.env;
  const child = ctx.spawn(command, args, { cwd: opts.cwd, env });

  void (async () => {
    try {
      for await (const line of ctx.lines(child.stderr)) opts.onStderr?.(line);
    } catch {
      /* the pipe closed with the process */
    }
  })();

  const lines = ctx.lines(child.stdout)[Symbol.asyncIterator]();
  let stopped = false;

  return {
    exited: child.exited,

    async next() {
      if (stopped) return null;
      try {
        const step = await lines.next();
        return step.done ? null : step.value;
      } catch {
        return null;
      }
    },

    write(data) {
      if (stopped) return;
      child.write(data.endsWith('\n') ? data : `${data}\n`);
    },

    async stop() {
      if (!stopped) {
        stopped = true;
        child.end();
      }
      return child.stop();
    },
  };
}

/**
 * A long-lived exec process — the transport under a session that outlives one turn.
 *
 * `runExec` owns a process for one turn and reaps it when the turn ends. This owns
 * one process for many turns: it writes frames on stdin when asked, and hands out
 * stdout lines one at a time, so the session can read up to the end of each turn.
 */
import type { AdapterCtx } from '@dirijen/protocol/adapter';
import { spawnExecChild } from './spawn-exec.ts';

export interface ExecProcessOptions {
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  /** stderr is diagnostic only, never parsed into events. */
  onStderr?: (line: string) => void;
  /** Optional grace period forwarded to ctx.spawn tree termination. */
  killGraceMs?: number;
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

export function openExecProcess(ctx: AdapterCtx, opts: ExecProcessOptions): ExecProcess {
  const { child, stderrDone, writeLine } = spawnExecChild(ctx, opts);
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
      if (!stopped) writeLine(data);
    },

    async stop() {
      if (!stopped) {
        stopped = true;
        child.end();
      }
      try {
        return await child.stop();
      } finally {
        void stderrDone;
      }
    },
  };
}

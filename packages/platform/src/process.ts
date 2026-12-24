/**
 * Local OS process liveness — the small process seam adapter task-liveness
 * probes use. Kept in platform so wrappers do not reach for `node:fs` directly.
 */
import { readFileSync } from 'node:fs';

/** Parse the one-letter process state from Linux `/proc/<pid>/stat`. */
export function parseProcStatState(stat: string): string | undefined {
  const closeParen = stat.lastIndexOf(')');
  return closeParen >= 0 ? stat[closeParen + 2] : undefined;
}

/** Linux zombies/dead tasks hold a PID but are not running. */
export function procStateIsDead(state: string | undefined): boolean {
  return state === 'Z' || state === 'X';
}

/** `kill(pid, 0)` failing with EPERM still proves the process exists (other uid). */
export function isAliveOnKillError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'EPERM';
}

/** Whether a local OS process is still running (treats Linux zombies as exited). */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return isAliveOnKillError(error);
  }
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      if (procStateIsDead(parseProcStatState(stat))) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Local OS process liveness — the small process seam adapter task-liveness
 * probes use. Kept in platform so wrappers do not reach for `node:fs` directly.
 */
import { nodeFileSystem } from './fs.ts';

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

export interface ProcessAliveOptions {
  readonly kill?: (pid: number, signal?: number | NodeJS.Signals) => unknown;
  readonly platform?: NodeJS.Platform;
  /**
   * Read `/proc/<pid>/stat` on Linux to filter zombies. Defaults to reading the
   * real `/proc` filesystem when using the default `process.kill`; disabled
   * automatically when a custom `kill` probe is supplied unless provided.
   */
  readonly readProcStat?: ((path: string) => string) | false;
}

/** Whether a local OS process is still running (treats Linux zombies as exited). */
export function isProcessAlive(pid: number, options?: ProcessAliveOptions): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const killFn = options?.kill ?? process.kill;
  try {
    killFn(pid, 0);
  } catch (error) {
    return isAliveOnKillError(error);
  }
  const platform = options?.platform ?? process.platform;
  const readProcStat =
    options?.readProcStat ??
    (options?.kill === undefined ? (path: string) => nodeFileSystem.readFileSync(path, 'utf8') : false);
  if (platform === 'linux' && readProcStat !== false) {
    try {
      const stat = readProcStat(`/proc/${pid}/stat`);
      if (procStateIsDead(parseProcStatState(stat))) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export interface KillableChild {
  readonly pid?: number | undefined;
  kill(signal?: NodeJS.Signals): unknown;
}

/**
 * Signal a spawned child and, on POSIX when detached into its own process
 * group, its entire process group (`-pid`), falling back to `child.kill`.
 */
export function signalProcessTree(
  child: KillableChild,
  signal: NodeJS.Signals,
  useGroup: boolean = process.platform !== 'win32',
  killFn: (pid: number, signal?: NodeJS.Signals) => unknown = process.kill,
): void {
  const pid = child.pid;
  if (useGroup && pid !== undefined && Number.isSafeInteger(pid) && pid > 0) {
    try {
      // Negative pid targets the whole process group. ESRCH means it is gone.
      killFn(-pid, signal);
      return;
    } catch {
      // Group may already be gone or not detached; fall back to direct child kill.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Child already exited.
  }
}

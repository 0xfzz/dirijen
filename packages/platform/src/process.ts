/**
 * Local OS process liveness — the small process seam adapter task-liveness
 * probes use. Kept in platform so wrappers do not reach for `node:fs` directly.
 */
import { execFileSync } from 'node:child_process';
import { nodeFileSystem } from './fs.ts';

const readText = (path: string): string => nodeFileSystem.readFileSync(path, 'utf8');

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

/** Start time (clock ticks since boot) from Linux `/proc/<pid>/stat`, field 22. */
export function parseProcStatStartTime(stat: string): string | undefined {
  const closeParen = stat.lastIndexOf(')');
  if (closeParen < 0) return undefined;
  // What follows `comm` starts at field 3 (state).
  return stat.slice(closeParen + 2).split(' ')[19] || undefined;
}

export interface ProcessStartIdOptions {
  readonly platform?: NodeJS.Platform;
  readonly readFile?: (path: string) => string;
  readonly runPs?: (pid: number) => string;
}

function psStartTime(pid: number): string {
  return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 2_000,
  });
}

/**
 * Identity of the process currently holding `pid`. PIDs are recycled, so anything
 * persisted across processes records this too. `undefined` when the OS cannot say
 * (Windows, or the process is gone).
 */
export function processStartId(pid: number, options: ProcessStartIdOptions = {}): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') return undefined;
  const read = options.readFile ?? readText;
  try {
    if (platform !== 'linux') return (options.runPs ?? psStartTime)(pid).trim() || undefined;
    const ticks = parseProcStatStartTime(read(`/proc/${pid}/stat`));
    if (ticks === undefined) return undefined;
    // Ticks restart at every boot; the boot id keeps them unambiguous.
    return `${read('/proc/sys/kernel/random/boot_id').trim()}/${ticks}`;
  } catch {
    return undefined;
  }
}

export interface ProcessAliveOptions {
  /** Identity recorded for this PID; a process with a different one is not it. */
  readonly startId?: string | undefined;
  /** Overrides {@link processStartId}; used only when `startId` is given. */
  readonly readStartId?: (pid: number) => string | undefined;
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
  const readProcStat = options?.readProcStat ?? (options?.kill === undefined ? readText : false);
  if (platform === 'linux' && readProcStat !== false) {
    try {
      const stat = readProcStat(`/proc/${pid}/stat`);
      if (procStateIsDead(parseProcStatState(stat))) return false;
    } catch {
      return false;
    }
  }
  if (options?.startId !== undefined) {
    const readStartId = options.readStartId ?? (options.kill === undefined ? processStartId : undefined);
    const current = readStartId?.(pid);
    // An unreadable identity is not evidence of a different process.
    if (current !== undefined && current !== options.startId) return false;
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

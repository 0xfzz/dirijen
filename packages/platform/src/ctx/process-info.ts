/**
 * Process identity and the in-process lock registry.
 *
 * The pid in a lock file cannot distinguish two runtimes in one process, so
 * same-process ownership is tracked here. The registry is module-scoped on
 * purpose (it must be shared by every runtime in the process) but lives behind
 * `AdapterCtx.process`, so tests can substitute a fake.
 */
import type { AdapterCtx } from '@dirijen/protocol';

const HELD = new Set<string>();

const isAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is just not ours to signal.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export function createProcessInfo(): AdapterCtx['process'] {
  return {
    pid: process.pid,
    platform: process.platform,
    isAlive,
    claimLock: (path) => void HELD.add(path),
    releaseLock: (path) => void HELD.delete(path),
    holdsLock: (path) => HELD.has(path),
  };
}

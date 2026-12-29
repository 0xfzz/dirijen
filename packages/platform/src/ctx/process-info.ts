/**
 * Process identity and the in-process lock registry.
 *
 * The pid in a lock file cannot distinguish two runtimes in one process, so
 * same-process ownership is tracked here. The registry is module-scoped on
 * purpose (it must be shared by every runtime in the process) but lives behind
 * `AdapterCtx.process`, so tests can substitute a fake.
 */
import type { AdapterCtx } from '@dirijen/protocol';
import { isProcessAlive, processStartId } from '../process.ts';

const HELD = new Set<string>();

export function createProcessInfo(
  isAlive: (pid: number, startId?: string) => boolean = (pid, startId) => isProcessAlive(pid, { startId }),
): AdapterCtx['process'] {
  return {
    pid: process.pid,
    platform: process.platform,
    isAlive,
    startId: (pid) => processStartId(pid),
    claimLock: (path) => void HELD.add(path),
    releaseLock: (path) => void HELD.delete(path),
    holdsLock: (path) => HELD.has(path),
  };
}

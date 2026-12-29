/**
 * PID liveness for coordination discovery files, which outlive their writer and
 * so must not trust a recycled PID.
 */
import { isProcessAlive, processStartId } from '@dirijen/platform';
import { defaultHostProcess, type HostProcessPort } from '../io-ports.ts';

export function isPidAlive(
  pid: number,
  proc: HostProcessPort = defaultHostProcess,
  startId?: string,
): boolean {
  if (proc === defaultHostProcess) return isProcessAlive(pid, { startId });
  return isProcessAlive(pid, {
    kill: (t, s) => proc.kill(t, s),
    platform: proc.platform,
    readProcStat: false,
  });
}

/** The writer's identity, to spread into its records; injected process ports have none. */
export function ownStartId(proc: HostProcessPort): { readonly startId?: string } {
  const startId = proc === defaultHostProcess ? processStartId(proc.pid) : undefined;
  return startId === undefined ? {} : { startId };
}

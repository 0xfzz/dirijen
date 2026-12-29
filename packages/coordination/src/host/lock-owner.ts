/**
 * Pure lock-owner/conflict vocabulary shared by host discovery and tests.
 */
import type { CoordHostDescriptor } from '../host-descriptor.ts';
import { CoordError } from '../types.ts';

export const COORD_HOST_STOP_DAEMON_COMMAND = 'dirijen agent daemon --stop';
export interface CoordHostLockOwner {
  readonly version: 1;
  readonly pid: number;
  readonly startId?: string;
  readonly token: string;
  readonly mode: 'web' | 'daemon';
  readonly startedAt: number;
}
export function parseCoordHostLockOwner(value: unknown): CoordHostLockOwner | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record['version'] !== 1 ||
    typeof record['pid'] !== 'number' ||
    typeof record['token'] !== 'string' ||
    record['token'] === '' ||
    (record['mode'] !== 'web' && record['mode'] !== 'daemon') ||
    typeof record['startedAt'] !== 'number'
  ) {
    return null;
  }
  return {
    version: 1,
    pid: record['pid'],
    ...(typeof record['startId'] === 'string' ? { startId: record['startId'] } : {}),
    token: record['token'],
    mode: record['mode'],
    startedAt: record['startedAt'],
  };
}
export type CoordHostConflictReason = 'live_host' | 'host_starting' | 'unresponsive_host';
export type CoordHostConflictAction = 'reuse_existing_host' | 'stop_existing_host';
export type CoordHostConflictPolicy = 'reuse_existing' | 'fail_closed';
export interface CoordHostConflictInput {
  readonly requesterMode: 'web' | 'daemon';
  readonly reason: CoordHostConflictReason;
  readonly owner: CoordHostDescriptor | null;
  readonly lockOwner: CoordHostLockOwner | null;
}
function conflictHintFor(input: CoordHostConflictInput, ownerLabel: string, canReuse: boolean): string {
  const stop = COORD_HOST_STOP_DAEMON_COMMAND;
  if (canReuse) return `Use the existing host or stop it with \`${stop}\`.`;
  if (input.requesterMode === 'daemon') {
    const state = input.reason === 'host_starting' ? 'still starting' : 'unresponsive';
    return `An existing coordination host (${ownerLabel}) is ${state}; retry shortly or stop it with \`${stop}\`.`;
  }
  if (input.owner?.mode === 'daemon') {
    return `A coordination daemon (pid ${input.owner.pid}) owns this state directory; stop it with \`${stop}\` before starting dirijen-web, or use a different --state-dir.`;
  }
  if (input.owner?.mode === 'web') {
    return `Another dirijen-web host (pid ${input.owner.pid}) owns this state directory; stop it before starting another web host, or use a different --state-dir.`;
  }
  return `Stop the existing coordination host with \`${stop}\` before starting dirijen-web, or use a different --state-dir.`;
}

/** DC-8 single-writer conflict details (daemon reuses; web fails closed). */
export class CoordHostConflictError extends CoordError {
  readonly requesterMode: 'web' | 'daemon';
  readonly reason: CoordHostConflictReason;
  readonly owner: CoordHostDescriptor | null;
  readonly lockOwner: CoordHostLockOwner | null;
  readonly action: CoordHostConflictAction;
  readonly policy: CoordHostConflictPolicy;
  readonly hint: string;
  readonly stopCommand = COORD_HOST_STOP_DAEMON_COMMAND;
  constructor(input: CoordHostConflictInput) {
    const ownerLabel =
      input.owner !== null
        ? `${input.owner.mode} pid ${input.owner.pid}`
        : input.lockOwner !== null
          ? `${input.lockOwner.mode} pid ${input.lockOwner.pid}`
          : 'another host';
    const message =
      input.reason === 'live_host'
        ? `coordination host already running (${ownerLabel})`
        : input.reason === 'host_starting'
          ? `coordination host startup already in progress (${ownerLabel})`
          : `coordination host is unresponsive (${ownerLabel})`;
    const canReuse = input.requesterMode === 'daemon' && input.reason === 'live_host';
    const action: CoordHostConflictAction = canReuse ? 'reuse_existing_host' : 'stop_existing_host';
    const policy: CoordHostConflictPolicy = canReuse ? 'reuse_existing' : 'fail_closed';
    const hint = conflictHintFor(input, ownerLabel, canReuse);
    super('INVALID_STATE', message, hint);
    this.name = 'CoordHostConflictError';
    this.requesterMode = input.requesterMode;
    this.reason = input.reason;
    this.owner = input.owner;
    this.lockOwner = input.lockOwner;
    this.action = action;
    this.policy = policy;
    this.hint = hint;
  }
}

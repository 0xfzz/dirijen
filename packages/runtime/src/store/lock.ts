/**
 * Runtime-store lock lifecycle and owner-only database permissions.
 */
import { readJsonFrom } from '@dirijen/platform';
import { type AdapterCtx, isRecord, StateLockedError } from '@dirijen/protocol';

export async function secureDbPermissions(ctx: AdapterCtx, dbPath: string): Promise<void> {
  if (ctx.process.platform === 'win32') return;
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    await ctx.fs.chmodIfExists(path, 0o600);
  }
}

export interface StateLock {
  acquire(): Promise<void>;
  release(): Promise<void>;
}

export function createStateLock(ctx: AdapterCtx, dir: string, lockPath: string): StateLock {
  let locked = false;

  return {
    /**
     * One runtime per stateDir. A lock left by a dead process is stale and taken
     * over; a live holder is a typed refusal, never silent interleaving.
     */
    async acquire(): Promise<void> {
      const startId = ctx.process.startId?.(ctx.process.pid);
      const mine = JSON.stringify({
        pid: ctx.process.pid,
        at: ctx.clock.now(),
        ...(startId !== undefined ? { startId } : {}),
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (await ctx.fs.createExclusive(lockPath, mine)) {
          ctx.process.claimLock(lockPath);
          locked = true;
          return;
        }
        let holder = 0;
        let holderStartId: string | undefined;
        try {
          const decoded = await readJsonFrom(ctx.fs, lockPath);
          if (isRecord(decoded) && typeof decoded['pid'] === 'number') holder = decoded['pid'];
          if (isRecord(decoded) && typeof decoded['startId'] === 'string') holderStartId = decoded['startId'];
        } catch {
          /* torn or empty lock: treat as stale */
        }
        if (holder === ctx.process.pid && ctx.process.holdsLock(lockPath)) {
          throw new StateLockedError(dir, holder);
        }
        if (holder === ctx.process.pid || !ctx.process.isAlive(holder, holderStartId)) {
          ctx.log.warn({ msg: 'removing stale state lock', holder });
          await ctx.fs.remove(lockPath);
        } else {
          throw new StateLockedError(dir, holder);
        }
      }
      throw new StateLockedError(dir, -1);
    },

    async release(): Promise<void> {
      if (!locked) return;
      locked = false;
      try {
        ctx.process.releaseLock(lockPath);
      } finally {
        // Ownership is scoped to this lock holder. An actual removal failure must
        // reach the close caller rather than masquerade as a successful cleanup.
        await ctx.fs.remove(lockPath);
      }
    },
  };
}

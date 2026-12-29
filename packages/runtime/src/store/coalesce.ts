/**
 * Coalesced dirty-session writes: rapid touches collapse into one transaction.
 * A failed batch stays pending; only successfully persisted snapshots are cleared.
 */
import type { AdapterCtx, Session } from '@dirijen/protocol';

export interface CoalescedWriteDeps {
  readonly ctx: Pick<AdapterCtx, 'log'>;
  readonly dirtySessions: Map<string, Session>;
  readonly readOnly: boolean;
  readonly isClosed: () => boolean;
  /** Persist the dirty batch; called only when writable and open. */
  readonly writeDirty: (dirty: readonly Session[]) => void;
  /** Additional retries after the initial failed attempt (bounded to 0..8). */
  readonly maxRetries?: number;
  readonly retryDelayMs?: (attempt: number) => number;
  /** Injectable scheduler for deterministic tests; defaults to setTimeout. */
  readonly scheduleRetry?: (retry: () => void, delayMs: number) => void;
}

export interface CoalescedSessionWriter {
  flush(): void;
  schedule(): void;
}

export function createCoalescedSessionWriter(deps: CoalescedWriteDeps): CoalescedSessionWriter {
  let retryScheduled = false;
  let retryAttempts = 0;
  const requestedRetries = deps.maxRetries ?? 2;
  const maxRetries =
    Number.isSafeInteger(requestedRetries) && requestedRetries >= 0 ? Math.min(requestedRetries, 8) : 2;

  const report = (error: unknown): void => {
    deps.ctx.log.error({ msg: 'flushing coalesced session touches failed', error: String(error) });
  };

  const flush = (): void => {
    // Never discard intent merely because a particular store cannot write it.
    if (deps.readOnly || deps.isClosed() || deps.dirtySessions.size === 0) return;
    const dirty = [...deps.dirtySessions.values()];
    // writeDirty is transactional: no snapshot is acknowledged until it returns.
    deps.writeDirty(dirty);
    for (const session of dirty) {
      // Another touch may have supplied a newer value while the write completed.
      if (deps.dirtySessions.get(session.id) === session) deps.dirtySessions.delete(session.id);
    }
    retryAttempts = 0;
  };

  const attempt = (): void => {
    if (deps.isClosed()) {
      retryScheduled = false;
      return;
    }
    try {
      flush();
      retryScheduled = false;
    } catch (error) {
      report(error);
      if (retryAttempts >= maxRetries) {
        retryScheduled = false;
        deps.ctx.log.error({ msg: 'coalesced write retries exhausted; dirty sessions remain pending' });
        return;
      }
      retryAttempts += 1;
      const requestedDelay = deps.retryDelayMs?.(retryAttempts) ?? retryAttempts * 25;
      const delay = Number.isFinite(requestedDelay)
        ? Math.min(2000, Math.max(0, requestedDelay))
        : retryAttempts * 25;
      try {
        if (deps.scheduleRetry) {
          deps.scheduleRetry(attempt, delay);
        } else {
          setTimeout(attempt, delay);
        }
      } catch (scheduleError) {
        retryScheduled = false;
        deps.ctx.log.error({
          msg: 'scheduling a coalesced write retry failed',
          error: String(scheduleError),
        });
      }
    }
  };

  const schedule = (): void => {
    if (retryScheduled || deps.isClosed()) return;
    retryScheduled = true;
    queueMicrotask(attempt);
  };

  return { flush, schedule };
}

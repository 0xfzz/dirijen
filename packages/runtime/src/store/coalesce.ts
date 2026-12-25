/**
 * Coalesced dirty-session writes: rapid touches collapse into one transaction
 * scheduled on a microtask.
 */
import type { AdapterCtx, Session } from '@dirijen/protocol';

export interface CoalescedWriteDeps {
  readonly ctx: AdapterCtx;
  readonly dirtySessions: Map<string, Session>;
  readonly readOnly: boolean;
  readonly isClosed: () => boolean;
  /** Persist the dirty batch; called only when writable and open. */
  readonly writeDirty: (dirty: readonly Session[]) => void;
}

export interface CoalescedSessionWriter {
  flush(): void;
  schedule(): void;
}

export function createCoalescedSessionWriter(deps: CoalescedWriteDeps): CoalescedSessionWriter {
  let touchFlushScheduled = false;

  const flush = (): void => {
    if (deps.dirtySessions.size === 0) return;
    const dirty = [...deps.dirtySessions.values()];
    deps.dirtySessions.clear();
    if (deps.readOnly || deps.isClosed()) return;
    deps.writeDirty(dirty);
  };

  const schedule = (): void => {
    if (touchFlushScheduled || deps.isClosed()) return;
    touchFlushScheduled = true;
    queueMicrotask(() => {
      touchFlushScheduled = false;
      // A scheduled flush has no caller to throw to; log instead of crashing.
      try {
        flush();
      } catch (error) {
        deps.ctx.log.error({ msg: 'flushing coalesced session touches failed', error: String(error) });
      }
    });
  };

  return { flush, schedule };
}

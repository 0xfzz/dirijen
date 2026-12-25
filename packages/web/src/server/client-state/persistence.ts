/**
 * Serialized snapshot persistence for client-owned state: awaited mutations go
 * through one queue, while background writes are coalesced into a tracked
 * worker that `flush()` drains before close.
 */

import { errorMessage } from '@dirijen/protocol';
import { Effect } from 'effect';

export interface PersistQueue {
  enqueue(): Promise<void>;
  schedule(): void;
  flush(): Promise<void>;
}

function logPersistFailure(error: unknown): void {
  // The stderr tap in `tapStderrLogs` turns this into a LogBuffer entry.
  process.stderr.write(
    `[dirijen:error] ${JSON.stringify({
      msg: 'client state save failed',
      error: errorMessage(error),
    })}\n`,
  );
}

export function createPersistQueue(persist: () => Promise<void>): PersistQueue {
  /**
   * Serialize every save through one queue so a background unread-marker write
   * cannot be reordered relative to an awaited mutation. The chain absorbs a
   * failed save (logging it) so it never becomes an unhandled rejection or
   * stalls later writes; the next save retries the full snapshot.
   */
  let persistChain: Promise<void> = Promise.resolve();
  const enqueue = (): Promise<void> => {
    const attempt = persistChain.then(async () => {
      try {
        await Effect.runPromise(
          Effect.tryPromise({
            try: persist,
            catch: (error) => error,
          }),
        );
      } catch (error) {
        logPersistFailure(error);
        throw error;
      }
    });
    // Keep the queue alive after a failed save while returning the failing
    // attempt to awaited callers. Attach a no-op observer so a background caller
    // that only logs cannot produce an unhandled-rejection event.
    persistChain = attempt.catch(() => undefined);
    void attempt.catch(() => undefined);
    return attempt;
  };

  /**
   * Background mutations (e.g. unread markers during stream decoration) cannot
   * await SQLite. Coalesce those writes into one tracked worker that keeps
   * draining until no mutation happened during the save; close() awaits it.
   */
  let backgroundDirty = false;
  let backgroundPersist: Promise<void> | null = null;
  const schedule = (): void => {
    backgroundDirty = true;
    if (backgroundPersist !== null) return;
    const worker = (async (): Promise<void> => {
      try {
        while (backgroundDirty) {
          backgroundDirty = false;
          await enqueue();
        }
      } catch {
        // enqueue already logged the failure; subsequent mutations retry
        // the full snapshot.
      }
    })();
    backgroundPersist = worker;
    void worker.finally(() => {
      if (backgroundPersist === worker) backgroundPersist = null;
      if (backgroundDirty) schedule();
    });
  };

  const flush = async (): Promise<void> => {
    for (;;) {
      await persistChain;
      const background = backgroundPersist;
      if (background === null) break;
      await background;
    }
  };

  return { enqueue, schedule, flush };
}

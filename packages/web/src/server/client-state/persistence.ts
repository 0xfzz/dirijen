/**
 * Serialized snapshot persistence for client-owned state: awaited mutations go
 * through one queue, while background writes are coalesced into a tracked
 * worker that `flush()` drains before close.
 */

import { errorMessage } from '@dirijen/protocol';

export interface PersistQueue {
  enqueue(): Promise<void>;
  execute<T>(operation: () => T | Promise<T>): Promise<T>;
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
  const execute = <T>(operation: () => T | Promise<T>): Promise<T> => {
    const attempt: Promise<T> = persistChain.then(async () => {
      try {
        return await operation();
      } catch (error) {
        logPersistFailure(error);
        throw error;
      }
    });
    // Keep the queue alive after a failed command while preserving its rejection
    // for the awaited caller. No later state change may be rolled back retroactively.
    persistChain = attempt.then(
      () => undefined,
      () => undefined,
    );
    return attempt;
  };

  const enqueue = (): Promise<void> => execute(persist);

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

  return { enqueue, execute, schedule, flush };
}

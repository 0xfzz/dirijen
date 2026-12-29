/**
 * Small helpers for the watch event stream: warning on non-interrupt failures and
 * releasing the runtime event iterator with a bounded wait.
 */

import type { StreamItem } from '@dirijen/protocol';
import { Cause, Duration, Effect } from 'effect';

export function warnUnlessInterrupted(prefix: string, cause: Cause.Cause<unknown>): void {
  if (!Cause.hasInterruptsOnly(cause)) {
    console.warn(`[dirijen] ${prefix}:`, String(Cause.squash(cause)));
  }
}

export function iteratorCleanupEffect(
  iterator: AsyncIterator<StreamItem>,
  timeoutMs: number,
): Effect.Effect<void> {
  return Effect.promise(() =>
    Promise.resolve(iterator.return?.()).then(
      () => undefined,
      (error: unknown) => {
        console.warn('[dirijen] watch event iterator cleanup failed:', String(error));
      },
    ),
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.sync(() => {
          console.warn('[dirijen] watch event iterator cleanup timed out');
        }),
    }),
    Effect.asVoid,
  );
}

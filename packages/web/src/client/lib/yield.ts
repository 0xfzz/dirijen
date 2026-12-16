/**
 * Cooperative main-thread yielding for long pure-compute loops.
 *
 * Long Tasks (> 50 ms) block input and paint; splitting work into budgeted
 * slices with a yield between slices keeps every task short while input
 * stays responsive. `scheduler.yield()` (when the browser offers it) is the
 * preferred yield — it resumes ahead of soon-to-fire timers — with a
 * macrotask fallback elsewhere. Work is bounded: an aborted signal stops
 * the loop promptly instead of letting stale work pile up.
 */

interface SchedulerWithYield {
  yield?: () => Promise<void>;
}

const scheduler = (globalThis as { scheduler?: SchedulerWithYield }).scheduler;

/** Yield to the main thread once. Resolves immediately when already aborted. */
export async function yieldToMain(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return;
  if (typeof scheduler?.yield === 'function') {
    await scheduler.yield();
    return;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

export interface RunChunkedOptions {
  /** Total units of work (e.g. lines/items). */
  readonly length: number;
  /** Process `[start, end)`; may be called many times with increasing ranges. */
  readonly step: (start: number, end: number) => void;
  /** Optional early-stop check polled between slices (e.g. a match cap). */
  readonly shouldStop?: () => boolean;
  readonly signal?: AbortSignal;
  /** Soft per-slice budget in ms; a slice never waits past it before yielding. */
  readonly budgetMs?: number;
}

/**
 * Run `step` over `[0, length)` in budgeted slices, yielding between slices.
 * Returns `false` when aborted (partial work stays with the caller) so
 * stale jobs — a superseded search, an unmounted panel — stop immediately.
 */
export async function runChunked(options: RunChunkedOptions): Promise<boolean> {
  const { length, step, shouldStop, signal } = options;
  const budgetMs = options.budgetMs ?? 8;
  let index = 0;
  while (index < length) {
    if (signal?.aborted === true) return false;
    if (shouldStop?.() === true) return true;
    const sliceStart = performance.now();
    // Always advance at least one unit so a slow unit cannot spin forever.
    step(index, Math.min(length, index + 1));
    index += 1;
    while (index < length) {
      if (performance.now() - sliceStart >= budgetMs) break;
      step(index, Math.min(length, index + 1));
      index += 1;
      if (shouldStop?.() === true) return true;
    }
    if (index < length) await yieldToMain(signal);
  }
  return signal?.aborted !== true;
}

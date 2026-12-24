/**
 * Pure connection-lifecycle state for the SSE response builder.
 *
 * Tracks the one-way open -> closed transition and the single cleanup callback
 * so `finish()`/client abort/cancel/enqueue-error races can be reasoned about
 * without Web Streams or timers. Production `createSseResponse` owns the
 * controller, abort listener, and keepalive timer and delegates the guards.
 */

export interface SseLifecycle {
  isClosed(): boolean;
  /** Transition open -> closed; returns true only for the first caller. */
  markClosed(): boolean;
  /** Store the disposer returned by the route's `connect` callback. */
  setCleanup(cleanup: () => void): void;
  hasCleanup(): boolean;
  /**
   * Run and clear the cleanup callback once. `report` observes any throw so a
   * failing disposer can never abort stream teardown.
   */
  runCleanup(report: (error: unknown) => void): boolean;
}

export function createSseLifecycle(): SseLifecycle {
  let closed = false;
  let cleanup: (() => void) | undefined;
  return {
    isClosed: () => closed,
    markClosed: () => {
      if (closed) return false;
      closed = true;
      return true;
    },
    setCleanup: (fn) => {
      cleanup = fn;
    },
    hasCleanup: () => cleanup !== undefined,
    runCleanup: (report) => {
      const fn = cleanup;
      cleanup = undefined;
      if (fn === undefined) return false;
      try {
        fn();
      } catch (error) {
        report(error);
      }
      return true;
    },
  };
}

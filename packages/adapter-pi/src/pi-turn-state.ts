/**
 * Single owner of Pi's turn lifecycle state for one RPC session.
 *
 * Pi reports its own run lifecycle (`agent_start` / `agent_settled`), rejects a
 * plain `prompt` while a run (or abort) is still active, emits late frames from
 * an aborted turn, and interleaves manual compaction RPC frames with agent
 * events. This state machine centralizes those rules so the session facade and
 * event channel never maintain shadow copies of them.
 */
export interface PiTurnState {
  /**
   * Observe one Pi RPC record type. Always updates the run lifecycle latch,
   * then reports whether the record should be translated: manual compaction
   * frames are suppressed, and stale aborted-turn frames are dropped until the
   * next `agent_start` (or the aborted turn's `agent_settled`) clears the fence.
   */
  admitRecord(recordType: string | undefined): boolean;
  /** Begin a turn channel; the active turn is not settled yet. */
  beginTurn(): void;
  /** Record a mapped event from the active turn channel (`turn.completed` settles it). */
  noteTurnEvent(eventType: string): void;
  /** True once the active turn emitted `turn.completed` or process exit synthesized one. */
  activeTurnSettled(): boolean;
  /** Mark the active turn settled (used by the process-exit handler). */
  markActiveTurnSettled(): void;
  /** Fence stale abort frames when an active turn is interrupted before settlement. */
  armStaleTurnOnInterrupt(): void;
  beginManualCompact(): void;
  endManualCompact(): void;
  /** Wait until any prior abort and active Pi run settle, or cancellation wins. */
  waitTurnReady(cancellation: Promise<void>, isCancelled: () => boolean): Promise<boolean>;
  /** Wait for an active Pi run to settle (returns immediately when idle). */
  waitForIdle(): Promise<void>;
  trackAbort(task: Promise<void>): void;
  clearAbort(task: Promise<void>): void;
  /** Release waiters when the RPC process exits. */
  markExited(): void;
}

export function createPiTurnState(initiallyRunning: boolean): PiTurnState {
  let runActive = initiallyRunning;
  let idleWaiters: Array<() => void> = [];
  let pendingAbort: Promise<void> | null = null;
  // Pi rejects a `prompt` RPC while the agent is still processing. An interrupt
  // can make Dirijen's turn look idle before Pi has finished aborting, so gate
  // the next `prompt` on Pi's own run lifecycle (`agent_start`/`agent_settled`)
  // and any in-flight abort request.
  let discardStaleTurn = false;
  let manualCompactActive = false;
  let activeTurnSettled = false;

  const releaseIdleWaiters = (): void => {
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const wake of waiters) wake();
  };

  const waitForIdle = (): Promise<void> => {
    if (!runActive) return Promise.resolve();
    return new Promise<void>((resolve) => {
      idleWaiters.push(resolve);
    });
  };

  return {
    admitRecord(recordType) {
      if (recordType === 'agent_start') {
        runActive = true;
      } else if (recordType === 'agent_settled') {
        runActive = false;
        releaseIdleWaiters();
      }

      if (manualCompactActive && (recordType === 'compaction_start' || recordType === 'compaction_end')) {
        return false;
      }
      // After interrupt, Pi's aborted turn may still emit its `agent_settled`
      // (and trailing frames) before it starts the next prompt. Drop those
      // stale frames instead of feeding them to the next turn's channel: a
      // late abort settlement must not complete (or cancel) the following
      // prompt.
      if (discardStaleTurn) {
        if (recordType === 'agent_settled') {
          discardStaleTurn = false;
          return false;
        }
        if (recordType !== 'agent_start') return false;
        discardStaleTurn = false;
      }
      return true;
    },

    beginTurn() {
      activeTurnSettled = false;
    },

    noteTurnEvent(eventType) {
      if (eventType === 'turn.completed') activeTurnSettled = true;
    },

    activeTurnSettled() {
      return activeTurnSettled;
    },

    markActiveTurnSettled() {
      activeTurnSettled = true;
    },

    armStaleTurnOnInterrupt() {
      if (!activeTurnSettled) discardStaleTurn = true;
    },

    beginManualCompact() {
      manualCompactActive = true;
    },

    endManualCompact() {
      manualCompactActive = false;
    },

    async waitTurnReady(cancellation, isCancelled) {
      const abort = pendingAbort;
      if (abort !== null) {
        await Promise.race([abort, cancellation]);
        if (isCancelled()) return false;
      }
      while (runActive) {
        await Promise.race([waitForIdle(), cancellation]);
        if (isCancelled()) return false;
      }
      return !isCancelled();
    },

    waitForIdle,

    trackAbort(task) {
      pendingAbort = task;
    },

    clearAbort(task) {
      if (pendingAbort === task) pendingAbort = null;
    },

    markExited() {
      runActive = false;
      releaseIdleWaiters();
    },
  };
}

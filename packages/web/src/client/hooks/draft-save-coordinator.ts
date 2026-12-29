import type { PromptReference } from '@dirijen/web-sdk';

export interface DraftSaveBody {
  readonly text: string;
  readonly references: readonly PromptReference[];
}

interface PendingDraftSave {
  readonly body: DraftSaveBody;
  readonly revision: number;
}

export interface DraftSaveCoordinator {
  /** Publish a new local revision, persisted after the normal debounce. */
  schedule(body: DraftSaveBody): void;
  /** Invalidate pending/hydrated old values and tombstone an older in-flight save. */
  clearAfterSubmit(): void;
  /** Persist the latest queued edit during unmount without repainting old state. */
  flush(): void;
  /** Retry the latest failed revision; stale failures are deliberately forgotten. */
  retry(): void;
  /** Stop new edits/timers. An explicitly flushed write may still settle. */
  dispose(): void;
}

export function createDraftSaveCoordinator({
  save,
  onError,
  delayMs = 300,
}: {
  readonly save: (body: DraftSaveBody) => Promise<unknown>;
  readonly onError: (error: unknown | null) => void;
  readonly delayMs?: number;
}): DraftSaveCoordinator {
  let revision = 0;
  let pending: PendingDraftSave | null = null;
  let ready = false;
  let inFlight = false;
  let accepting = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failed: PendingDraftSave | null = null;

  const clearTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const pump = (): void => {
    if (inFlight || !ready || pending === null) return;
    const current = pending;
    pending = null;
    ready = false;
    inFlight = true;
    void save(current.body)
      .then(() => {
        if (current.revision !== revision) return;
        failed = null;
        onError(null);
      })
      .catch((error: unknown) => {
        if (current.revision !== revision) return;
        failed = current;
        onError(error);
      })
      .finally(() => {
        inFlight = false;
        // A newer ready value may have been queued while this request ran.
        // Serial requests are what make server write order match local order.
        pump();
      });
  };

  const scheduleReady = (body: DraftSaveBody, immediate: boolean): void => {
    if (!accepting) return;
    revision += 1;
    pending = {
      revision,
      body: { text: body.text, references: [...body.references] },
    };
    failed = null;
    onError(null);
    clearTimer();
    if (immediate) {
      ready = true;
      pump();
      return;
    }
    ready = false;
    timer = setTimeout(() => {
      timer = null;
      ready = true;
      pump();
    }, delayMs);
  };

  return {
    schedule(body): void {
      scheduleReady(body, false);
    },
    clearAfterSubmit(): void {
      if (!accepting) return;
      revision += 1;
      clearTimer();
      failed = null;
      onError(null);
      // The accepted prompt clears the server draft. If an older write is
      // already in flight, append one empty write so it cannot recreate the
      // just-submitted value after that clear. New edits supersede this too.
      pending = inFlight ? { revision, body: { text: '', references: [] } } : null;
      ready = pending !== null;
      pump();
    },
    flush(): void {
      clearTimer();
      if (pending === null) return;
      ready = true;
      pump();
    },
    retry(): void {
      if (failed === null || failed.revision !== revision) return;
      scheduleReady(failed.body, true);
    },
    dispose(): void {
      accepting = false;
      clearTimer();
    },
  };
}

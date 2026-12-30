/**
 * Waits a moment after an ask appears before announcing it, so one that policy
 * or bypass mode answers immediately never reaches the person.
 */
import {
  type AnnouncedAsk,
  type AnnounceState,
  INITIAL_ANNOUNCE_STATE,
  observeAsks,
  takeDue,
} from './announce-model.ts';
import { selectWaiting, type WaitingAsk } from './inbox-model.ts';

export const ANNOUNCE_SETTLE_MS = 1000;

export type AnnounceableAsk = WaitingAsk & AnnouncedAsk;

export interface AnnouncerOptions<T extends AnnounceableAsk> {
  /** Called with the new asks still waiting once the settle delay passes. */
  readonly announce: (due: readonly T[]) => void;
  /** Runs `run` later and returns a cancel function. */
  readonly schedule?: ((run: () => void, ms: number) => () => void) | undefined;
  readonly now?: (() => number) | undefined;
}

export interface AttentionAnnouncer<T> {
  /** Feed every change of the loaded pending list. */
  update(pending: readonly T[]): void;
  dispose(): void;
}

function scheduleTimeout(run: () => void, ms: number): () => void {
  const handle = setTimeout(run, ms);
  return () => clearTimeout(handle);
}

export function createAttentionAnnouncer<T extends AnnounceableAsk>({
  announce,
  schedule = scheduleTimeout,
  now = Date.now,
}: AnnouncerOptions<T>): AttentionAnnouncer<T> {
  let state: AnnounceState = INITIAL_ANNOUNCE_STATE;
  let latest: readonly T[] = [];
  let cancel: (() => void) | null = null;

  const flush = (): void => {
    cancel = null;
    const taken = takeDue(state, selectWaiting(latest, now()));
    state = taken.state;
    if (taken.due.length > 0) announce(taken.due);
  };

  return {
    update(pending) {
      latest = pending;
      state = observeAsks(state, selectWaiting(pending, now()));
      if (state.fresh.length > 0 && cancel === null) cancel = schedule(flush, ANNOUNCE_SETTLE_MS);
    },
    dispose() {
      cancel?.();
      cancel = null;
    },
  };
}

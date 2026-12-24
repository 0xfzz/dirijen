/**
 * Pure attention-list event fold.
 *
 * Extracted from `hooks/use-attention.ts` so request insertion, in-place
 * updates, answers/expiry, session close/delete, and lagged-reload detection
 * can be modeled without React or SSE transport.
 */
import type { AttentionRequest, StreamItem } from '@dirijen/web-sdk';

export interface AttentionFold {
  readonly next: AttentionRequest[];
  readonly changed: boolean;
}

/** Fold one stream item into the pending attention list. */
export function applyAttentionEvent(list: readonly AttentionRequest[], item: StreamItem): AttentionFold {
  if (item.stream === 'agent') {
    if (item.event.type !== 'permission.request') return { next: [...list], changed: false };
    const req = item.event.request;
    const idx = list.findIndex((candidate) => candidate.id === req.id);
    if (idx >= 0) {
      const next = list.slice();
      next[idx] = req;
      return { next, changed: true };
    }
    return { next: [...list, req], changed: true };
  }

  if (item.stream !== 'runtime') return { next: [...list], changed: false };
  const event = item.event;
  if (event.type === 'attention.answered' || event.type === 'attention.expired') {
    const next = list.filter((candidate) => candidate.id !== event.requestId);
    return { next, changed: next.length !== list.length };
  }
  if (event.type === 'session.closed' || event.type === 'session.deleted') {
    const next = list.filter((candidate) => candidate.sessionId !== event.sessionId);
    return { next, changed: next.length !== list.length };
  }
  return { next: [...list], changed: false };
}

export interface AttentionReplay {
  readonly next: AttentionRequest[];
  readonly changed: boolean;
  /** A lagged frame invalidates the fetched base and forces a reload. */
  readonly reload: boolean;
}

/** Replay frames buffered while an attention fetch was in flight onto the fetched base. */
export function replayAttentionEvents(
  base: readonly AttentionRequest[],
  items: readonly StreamItem[],
): AttentionReplay {
  let merged = [...base];
  let changed = false;
  for (const item of items) {
    if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
      return { next: merged, changed, reload: true };
    }
    const applied = applyAttentionEvent(merged, item);
    if (applied.changed) {
      merged = applied.next;
      changed = true;
    }
  }
  return { next: merged, changed, reload: false };
}

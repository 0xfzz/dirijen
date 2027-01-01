import type { Message } from '@dirijen/web-sdk';
import { useSyncExternalStore } from 'react';
import { mergeOlderMessages } from './fold.ts';

const EMPTY_MESSAGES: readonly Message[] = [];
const EMPTY_OLDER: readonly Message[] = [];

/**
 * The one client-side transcript message store.
 *
 * Both the live streaming folder (core transcript) and retained native-history
 * pages (older transcript) publish here; the store composes the merged
 * transcript once and exposes stable selectors. Retained snapshots are capped:
 * a long-lived shell that visits many sessions must not retain every transcript
 * forever. Eviction is LRU and never evicts a session with live subscribers —
 * those are in open panes whose next publish re-adds the entry if it was stale.
 */
export const MAX_SNAPSHOT_SESSIONS = 16;

interface ThreadSnapshotRecord {
  readonly core: readonly Message[];
  readonly older: readonly Message[];
  readonly messages: readonly Message[];
}

const records = new Map<string, ThreadSnapshotRecord>();
/** Sessions whose transcript has arrived; an empty one before that means "loading". */
const loadedSessions = new Set<string>();
const listenersBySession = new Map<string, Set<() => void>>();

function evictOverflowSnapshots(): void {
  while (records.size > MAX_SNAPSHOT_SESSIONS) {
    let evicted = false;
    for (const sessionId of records.keys()) {
      if ((listenersBySession.get(sessionId)?.size ?? 0) > 0) continue;
      records.delete(sessionId);
      loadedSessions.delete(sessionId);
      evicted = true;
      break;
    }
    if (!evicted) return;
  }
}

function emit(sessionId: string): void {
  const listeners = listenersBySession.get(sessionId);
  if (listeners === undefined) return;
  for (const listener of listeners) {
    listener();
  }
}

function writeTranscript(sessionId: string, core: readonly Message[], older: readonly Message[]): void {
  const normalizedOlder = older.length === 0 ? EMPTY_OLDER : older;
  const existing = records.get(sessionId);
  if (existing !== undefined && existing.core === core && existing.older === normalizedOlder) {
    return;
  }
  const messages = normalizedOlder.length === 0 ? core : mergeOlderMessages(normalizedOlder, core);
  // delete+set refreshes LRU recency for the eviction pass below.
  records.delete(sessionId);
  records.set(sessionId, { core, older: normalizedOlder, messages });
  evictOverflowSnapshots();
  emit(sessionId);
}

export interface ThreadTranscriptUpdate {
  readonly core: readonly Message[];
  readonly older?: readonly Message[] | undefined;
}

/** Call before publishing, so the publish carries the new state to subscribers. */
export function setThreadLoaded(sessionId: string, loaded: boolean): void {
  if (loaded) loadedSessions.add(sessionId);
  else loadedSessions.delete(sessionId);
}

export function useThreadLoaded(sessionId: string | undefined): boolean {
  return useSyncExternalStore(
    (listener) => subscribeSession(sessionId, listener),
    () => sessionId !== undefined && loadedSessions.has(sessionId),
    () => false,
  );
}

/** Publish the core + retained-older transcript for a session in one update. */
export function setThreadTranscript(sessionId: string, update: ThreadTranscriptUpdate): void {
  const existing = records.get(sessionId);
  writeTranscript(sessionId, update.core, update.older ?? existing?.older ?? EMPTY_OLDER);
}

/** Publish only the core transcript, preserving any retained older pages. */
export function publishThreadCoreMessages(sessionId: string, core: readonly Message[]): void {
  const existing = records.get(sessionId);
  writeTranscript(sessionId, core, existing?.older ?? EMPTY_OLDER);
}

/** Publish only the retained older pages, preserving the core transcript. */
export function publishThreadOlderMessages(sessionId: string, older: readonly Message[]): void {
  const existing = records.get(sessionId);
  writeTranscript(sessionId, existing?.core ?? EMPTY_MESSAGES, older);
}

/** Publish a complete transcript snapshot (compatibility API). */
export function publishThreadMessages(sessionId: string, messages: readonly Message[]): void {
  writeTranscript(sessionId, messages, EMPTY_OLDER);
}

export function getThreadMessages(sessionId: string | undefined): readonly Message[] {
  if (sessionId === undefined) return EMPTY_MESSAGES;
  return records.get(sessionId)?.messages ?? EMPTY_MESSAGES;
}

/** Read the stored core + older arrays (used by tests/debugging). */
export function getThreadTranscript(
  sessionId: string,
): { readonly core: readonly Message[]; readonly older: readonly Message[] } | undefined {
  const record = records.get(sessionId);
  return record === undefined ? undefined : { core: record.core, older: record.older };
}

function subscribeSession(sessionId: string | undefined, listener: () => void): () => void {
  if (sessionId === undefined) return () => {};
  let set = listenersBySession.get(sessionId);
  if (set === undefined) {
    set = new Set();
    listenersBySession.set(sessionId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set?.size === 0) {
      listenersBySession.delete(sessionId);
    }
  };
}

/**
 * Subscribe to a session's latest folded messages without storing them in parent
 * shell state (avoiding 60fps root re-renders during streaming).
 */
export function useThreadMessages(sessionId: string | undefined, enabled = true): readonly Message[] {
  const activeId = enabled ? sessionId : undefined;
  return useSyncExternalStore(
    (listener) => subscribeSession(activeId, listener),
    () => getThreadMessages(activeId),
    () => EMPTY_MESSAGES,
  );
}

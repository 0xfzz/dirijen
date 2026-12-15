import type { Message, StreamItem } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createFolder, type Folder, maxMessageSeq, mergeOlderMessages } from '../thread/fold.ts';
import type { EventHub } from './event-hub.ts';

export type ThreadClient = Pick<SessionApi, 'messagesSnapshot' | 'nativeHistory'>;

export interface ThreadState {
  messages: Message[];
  loading: boolean;
  error: string | null;
  /** Re-read `messages()`. Used after a send and after a rollback/lag. */
  refresh: () => void;
  /** The harness's own earlier turns exist and have not all been shown. */
  hasOlder: boolean;
  loadingOlder: boolean;
  /** Fetch the next-older page of the harness's own transcript. */
  loadOlder: () => void;
}

interface CachedThreadEntry {
  readonly folder: Folder;
  watermark: number;
  dirty: boolean;
}

interface HubCacheBucket {
  readonly entries: Map<string, CachedThreadEntry>;
  readonly activeCounts: Map<string, number>;
}

const MAX_CACHED_THREADS = 8;
const threadCaches = new WeakMap<EventHub, HubCacheBucket>();

function hubThreadBucket(events: EventHub): HubCacheBucket {
  let bucket = threadCaches.get(events);
  if (bucket === undefined) {
    const entries = new Map<string, CachedThreadEntry>();
    const activeCounts = new Map<string, number>();
    bucket = { entries, activeCounts };
    threadCaches.set(events, bucket);
    // Keep cached inactive transcripts (e.g. off-page mobile panes) live and gap-free
    // without re-fetching HTTP snapshots on every page flip.
    events.subscribe((item: StreamItem) => {
      if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
        for (const entry of entries.values()) entry.dirty = true;
        return;
      }
      if (item.sessionId == null) return;
      if ((activeCounts.get(item.sessionId) ?? 0) > 0) return;
      const entry = entries.get(item.sessionId);
      if (entry === undefined || entry.dirty) return;
      if (item.stream !== 'plugin' && item.seq <= entry.watermark) return;
      entry.folder.apply(item);
      if (item.stream !== 'plugin') entry.watermark = item.seq;
    });
  }
  return bucket;
}

function acquireCachedSession(events: EventHub, sessionId: string): () => void {
  const { activeCounts } = hubThreadBucket(events);
  activeCounts.set(sessionId, (activeCounts.get(sessionId) ?? 0) + 1);
  return () => {
    const next = (activeCounts.get(sessionId) ?? 0) - 1;
    if (next <= 0) {
      activeCounts.delete(sessionId);
    } else {
      activeCounts.set(sessionId, next);
    }
  };
}

function getCachedThread(events: EventHub, sessionId: string): CachedThreadEntry | undefined {
  const { entries } = hubThreadBucket(events);
  const entry = entries.get(sessionId);
  if (entry === undefined || entry.dirty) return undefined;
  entries.delete(sessionId);
  entries.set(sessionId, entry);
  return entry;
}

function setCachedThread(events: EventHub, sessionId: string, entry: CachedThreadEntry): void {
  const { entries } = hubThreadBucket(events);
  entries.delete(sessionId);
  entries.set(sessionId, entry);
  while (entries.size > MAX_CACHED_THREADS) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

function deleteCachedThread(events: EventHub, sessionId: string): void {
  threadCaches.get(events)?.entries.delete(sessionId);
}

/**
 * The active transcript.
 *
 * Seeded from `messagesSnapshot()` (core's projection plus exact `x-dirijen-seq`
 * watermark) and kept live by folding stream events onto it:
 *
 *   - events arriving while a snapshot load is in flight are buffered and
 *     replayed in seq order once the snapshot lands, so nothing is ever lost;
 *   - events at or below the snapshot's `seq` watermark are dropped so there are
 *     never duplicates;
 *   - `session.rolledBack` folds directly in place; only `stream.lagged`
 *     re-syncs the snapshot.
 */
export function useThread(
  client: ThreadClient,
  events: EventHub,
  sessionId: string | null,
  /** An adopted session has a past the core log does not hold; it opens on history. */
  adopted = false,
  /** The harness keeps its own transcript, so it can backfill a pruned core log. */
  nativeHistory = false,
): ThreadState {
  const [messages, setMessages] = useState<Message[]>([]);
  const [ownerSessionId, setOwnerSessionId] = useState<string | null>(null);
  const [older, setOlder] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** The first native-history page for this session has settled (hit or miss). */
  const [olderReady, setOlderReady] = useState(false);
  const olderGenRef = useRef(0);
  const fallbackTriedRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isCurrentSession = sessionId !== null && ownerSessionId === sessionId;

  const folderRef = useRef<Folder | null>(null);
  const watermarkRef = useRef(0);
  const generationRef = useRef(0);
  const loadingRef = useRef(false);
  const bufferedRef = useRef<StreamItem[]>([]);
  const flushRafRef = useRef<number | null>(null);
  const flushPendingRef = useRef(false);

  const cancelScheduledFlush = useCallback((): void => {
    flushPendingRef.current = false;
    if (flushRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(flushRafRef.current);
    }
    flushRafRef.current = null;
  }, []);

  const flushNow = useCallback((): void => {
    cancelScheduledFlush();
    const folder = folderRef.current;
    if (folder !== null) setMessages(folder.messages());
  }, [cancelScheduledFlush]);

  const scheduleFlush = useCallback(
    (immediate: boolean): void => {
      if (immediate || typeof requestAnimationFrame !== 'function') {
        flushNow();
        return;
      }
      flushPendingRef.current = true;
      if (flushRafRef.current !== null) return;
      flushRafRef.current = requestAnimationFrame(() => {
        flushRafRef.current = null;
        if (!flushPendingRef.current) return;
        flushPendingRef.current = false;
        const folder = folderRef.current;
        if (folder !== null) setMessages(folder.messages());
      });
    },
    [flushNow],
  );

  const load = useCallback(
    async (id: string): Promise<void> => {
      const generation = generationRef.current + 1;
      generationRef.current = generation;
      loadingRef.current = true;
      bufferedRef.current = [];
      setLoading(true);
      try {
        const { messages: base, seq } = await client.messagesSnapshot(id);
        if (generation !== generationRef.current) return;

        const folder = createFolder(base);
        let watermark = Math.max(seq, maxMessageSeq(base));

        for (const item of bufferedRef.current) {
          if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
            bufferedRef.current = [];
            void load(id);
            return;
          }
          if (item.sessionId !== id) continue;
          if (item.stream !== 'plugin' && item.seq <= watermark) continue;
          folder.apply(item);
          if (item.stream !== 'plugin') watermark = item.seq;
        }
        bufferedRef.current = [];

        folderRef.current = folder;
        watermarkRef.current = watermark;
        loadingRef.current = false;
        setCachedThread(events, id, { folder, watermark, dirty: false });
        setOwnerSessionId(id);
        setMessages(folder.messages());
        setError(null);
      } catch (caught) {
        if (generation !== generationRef.current) return;
        loadingRef.current = false;
        bufferedRef.current = [];
        setError(describeError(caught));
      } finally {
        if (generation === generationRef.current) {
          loadingRef.current = false;
          setLoading(false);
        }
      }
    },
    [client, events],
  );

  useEffect(() => {
    cancelScheduledFlush();
    folderRef.current = null;
    watermarkRef.current = 0;
    bufferedRef.current = [];

    if (sessionId === null) {
      generationRef.current += 1;
      loadingRef.current = false;
      setOwnerSessionId(null);
      setMessages([]);
      setError(null);
      setLoading(false);
      return;
    }

    const releaseSession = acquireCachedSession(events, sessionId);
    const cached = getCachedThread(events, sessionId);
    if (cached !== undefined) {
      generationRef.current += 1;
      loadingRef.current = false;
      folderRef.current = cached.folder;
      watermarkRef.current = cached.watermark;
      setOwnerSessionId(sessionId);
      setMessages(cached.folder.messages());
      setError(null);
      setLoading(false);
    } else {
      setOwnerSessionId(null);
      setMessages([]);
      setError(null);
      void load(sessionId);
    }

    const unsubscribe = events.subscribe((item: StreamItem) => {
      if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
        deleteCachedThread(events, sessionId);
        void load(sessionId);
        return;
      }
      if (item.sessionId !== sessionId) return;
      if (loadingRef.current) {
        bufferedRef.current.push(item);
        return;
      }
      if (item.stream !== 'plugin' && item.seq <= watermarkRef.current) return;
      const folder = folderRef.current;
      if (folder === null) return;
      folder.apply(item);
      if (item.stream !== 'plugin') {
        watermarkRef.current = item.seq;
        const cachedEntry = hubThreadBucket(events).entries.get(sessionId);
        if (cachedEntry !== undefined && cachedEntry.folder === folder) {
          cachedEntry.watermark = item.seq;
        }
      }

      const isUrgent =
        (item.stream === 'agent' &&
          (item.event.type === 'turn.completed' ||
            item.event.type === 'error' ||
            item.event.type === 'permission.request')) ||
        (item.stream === 'runtime' &&
          (item.event.type === 'session.state' ||
            item.event.type === 'prompt.submitted' ||
            item.event.type === 'session.rolledBack'));
      scheduleFlush(isUrgent);
    });

    return () => {
      releaseSession();
      unsubscribe();
      cancelScheduledFlush();
    };
  }, [cancelScheduledFlush, events, load, scheduleFlush, sessionId]);

  // Page the newest harness history in when an adopted session opens.
  const fetchOlder = useCallback(
    (id: string, from: string | undefined, reset: boolean): void => {
      olderGenRef.current += 1;
      const generation = olderGenRef.current;
      setLoadingOlder(true);
      void client
        .nativeHistory(id, from === undefined ? {} : { cursor: from })
        .then((page) => {
          if (generation !== olderGenRef.current) return;
          setOlder((current) => (reset ? page.messages : [...page.messages, ...current]));
          setCursor(page.nextCursor);
          setHasOlder(page.nextCursor !== undefined);
        })
        .catch((caught: unknown) => {
          if (generation === olderGenRef.current) setError(describeError(caught));
        })
        .finally(() => {
          if (generation === olderGenRef.current) {
            setLoadingOlder(false);
            setOlderReady(true);
          }
        });
    },
    [client],
  );

  useEffect(() => {
    olderGenRef.current += 1;
    fallbackTriedRef.current = null;
    setOlder([]);
    setCursor(undefined);
    setHasOlder(false);
    setLoadingOlder(false);
    setOlderReady(false);
    if (sessionId !== null && adopted) fetchOlder(sessionId, undefined, true);
  }, [adopted, fetchOlder, sessionId]);

  // A non-adopted session normally reads from the core log. If that bounded log
  // has already pruned its turns, the harness's own transcript is the only copy
  // left, so open on it rather than showing an empty thread.
  useEffect(() => {
    if (sessionId === null || adopted || !nativeHistory) return;
    if (loading || !isCurrentSession || messages.length > 0) return;
    if (fallbackTriedRef.current === sessionId) return;
    fallbackTriedRef.current = sessionId;
    fetchOlder(sessionId, undefined, true);
  }, [adopted, fetchOlder, isCurrentSession, loading, messages.length, nativeHistory, sessionId]);

  const loadOlder = useCallback((): void => {
    if (sessionId !== null && hasOlder && !loadingOlder) fetchOlder(sessionId, cursor, false);
  }, [cursor, fetchOlder, hasOlder, loadingOlder, sessionId]);

  const refresh = useCallback((): void => {
    if (sessionId !== null) void load(sessionId);
  }, [load, sessionId]);

  // While the core snapshot has settled empty but a native-history page is
  // still owed (adopted session, or the pruned-log fallback about to fire),
  // the thread is still loading — reporting idle here painted the empty
  // canvas for a frame before the native history replaced it.
  const awaitingNativeHistory =
    sessionId !== null &&
    isCurrentSession &&
    !olderReady &&
    messages.length === 0 &&
    (adopted || nativeHistory);

  return {
    // Native `older` pages describe the same turns as the core fold; trim the
    // overlap so the boundary prompt is never shown twice.
    messages: !isCurrentSession ? [] : older.length === 0 ? messages : mergeOlderMessages(older, messages),
    loading: loading || awaitingNativeHistory || (sessionId !== null && !isCurrentSession && error === null),
    error,
    refresh,
    hasOlder: isCurrentSession ? hasOlder : false,
    loadingOlder: isCurrentSession ? loadingOlder : false,
    loadOlder,
  };
}

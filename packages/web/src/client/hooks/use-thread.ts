import type { Message, StreamItem } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { describeError, messagesDecoder } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { shellOfflineCache } from '../lib/offline-cache.ts';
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

export interface CachedThreadEntry {
  readonly folder: Folder;
  watermark: number;
  /** The stream lagged: the folder may have missed events, reload the snapshot. */
  dirty: boolean;
  /**
   * Events arrived while this entry was inactive. They are deliberately NOT
   * folded (no background CPU/heap churn for off-screen panes); the next
   * activation reloads the authoritative snapshot instead — see
   * `getCachedThread`, which refuses stale entries so `useThread` falls
   * through to its snapshot `load`.
   */
  stale: boolean;
}

/** Newest native-history pages retained in memory; older pages are truncated. */
export const MAX_OLDER_PAGES = 4;
/** Hard bound on retained native-history messages across all `older` pages. */
export const MAX_OLDER_MESSAGES = 1_000;

/**
 * Prepend one fetched native-history page to the retained `older` window,
 * truncating the oldest end so the window never exceeds
 * `MAX_OLDER_PAGES` pages / `MAX_OLDER_MESSAGES` messages. `pageSizes`
 * tracks how many retained messages each already-kept page contributed, so
 * page-granular truncation drops whole pages from the oldest end first.
 * Messages truncated here are genuinely dropped from the client window —
 * they can be re-fetched by paging, at the cost of the oldest turns no
 * longer being resident.
 */
export function mergeOlderPage(
  current: readonly Message[],
  page: readonly Message[],
  reset: boolean,
  pageSizes: readonly number[],
): { messages: Message[]; pageSizes: number[] } {
  const sizes = reset ? [page.length] : [...pageSizes, page.length];
  const messages = reset ? page.slice() : [...page, ...current];

  // `sizes` is in fetch order (newest page first); the oldest messages sit
  // at the FRONT of `messages`, so truncation consumes `sizes` from its end.
  let drop = 0;
  while (sizes.length > MAX_OLDER_PAGES) {
    drop += sizes.pop() ?? 0;
  }
  while (messages.length - drop > MAX_OLDER_MESSAGES && sizes.length > 0) {
    const excess = messages.length - drop - MAX_OLDER_MESSAGES;
    const oldestSize = sizes[sizes.length - 1] ?? 0;
    const take = Math.min(excess, oldestSize);
    drop += take;
    if (take >= oldestSize) sizes.pop();
    else sizes[sizes.length - 1] = oldestSize - take;
  }
  return { messages: drop > 0 ? messages.slice(drop) : messages, pageSizes: sizes };
}

interface HubCacheBucket {
  readonly entries: Map<string, CachedThreadEntry>;
  readonly activeCounts: Map<string, number>;
}

const MAX_CACHED_THREADS = 8;
const threadCaches = new WeakMap<EventHub, HubCacheBucket>();

// The cache-policy helpers below are exported for unit tests of the
// inactive-entry stale/reload behavior; production callers are internal.
export function hubThreadBucket(events: EventHub): HubCacheBucket {
  let bucket = threadCaches.get(events);
  if (bucket === undefined) {
    const entries = new Map<string, CachedThreadEntry>();
    const activeCounts = new Map<string, number>();
    bucket = { entries, activeCounts };
    threadCaches.set(events, bucket);
    // Inactive cached transcripts (e.g. off-page mobile panes) are NOT kept
    // live by folding: that costs a shell clone + retained-heap growth per
    // event for a session nobody is looking at. Instead the entry is marked
    // stale and the next activation reloads the authoritative snapshot
    // (`getCachedThread` refuses stale entries, so `useThread` re-loads).
    events.subscribe((item: StreamItem) => {
      if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
        for (const entry of entries.values()) entry.dirty = true;
        return;
      }
      if (item.sessionId == null) return;
      if ((activeCounts.get(item.sessionId) ?? 0) > 0) return;
      const entry = entries.get(item.sessionId);
      if (entry === undefined || entry.dirty || entry.stale) return;
      if (item.stream !== 'plugin' && item.seq <= entry.watermark) return;
      entry.stale = true;
    });
  }
  return bucket;
}

export function acquireCachedSession(events: EventHub, sessionId: string): () => void {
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

export function getCachedThread(events: EventHub, sessionId: string): CachedThreadEntry | undefined {
  const { entries } = hubThreadBucket(events);
  const entry = entries.get(sessionId);
  // Dirty (lagged) and stale (missed deltas while inactive) entries are both
  // unusable: returning `undefined` makes `useThread` reload the snapshot.
  if (entry === undefined || entry.dirty || entry.stale) return undefined;
  entries.delete(sessionId);
  entries.set(sessionId, entry);
  return entry;
}

export function setCachedThread(events: EventHub, sessionId: string, entry: CachedThreadEntry): void {
  const { entries } = hubThreadBucket(events);
  entries.delete(sessionId);
  entries.set(sessionId, entry);
  while (entries.size > MAX_CACHED_THREADS) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

export function deleteCachedThread(events: EventHub, sessionId: string): void {
  threadCaches.get(events)?.entries.delete(sessionId);
}

/**
 * Local-first transcript persistence: the last window of a session is kept
 * in the bounded offline cache so a cold reload paints the conversation
 * instantly (zero RTT) while the authoritative snapshot revalidates.
 * Writes happen on snapshot load only — never per streamed delta.
 */
const THREAD_SEED_MAX_MESSAGES = 250;
const THREAD_SEED_TIMEOUT_MS = 250;

interface StoredThreadWindow {
  readonly messages: Message[];
  readonly seq: number;
}

function threadSeedKey(sessionId: string): string {
  return `thread:${sessionId}`;
}

function decodeStoredThreadWindow(value: unknown): StoredThreadWindow {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected thread window');
  }
  const seq = Reflect.get(value, 'seq');
  const messages = Reflect.get(value, 'messages');
  if (typeof seq !== 'number' || !Number.isFinite(seq) || !Array.isArray(messages)) {
    throw new Error('invalid thread window');
  }
  return { messages: messagesDecoder(messages), seq };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined);
        if (timeout.aborted) resolve(undefined);
        else timeout.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (onAbort !== undefined) timeout.removeEventListener('abort', onAbort);
  }
}

/** Per-session folder-change listeners (optimistic appends/discards). */
const threadFolderListeners = new WeakMap<EventHub, Map<string, Set<() => void>>>();

function notifyThreadFolderChanged(events: EventHub, sessionId: string): void {
  const listeners = threadFolderListeners.get(events)?.get(sessionId);
  if (listeners === undefined) return;
  for (const listener of listeners) listener();
}

export interface OptimisticUserMessage {
  readonly id: string;
  /** Roll the local echo back (prompt submission failed). Idempotent. */
  discard(): void;
}

/**
 * Append an optimistic user bubble to the session's live folder (remote-first
 * zero-extra-RTT submit): the composer calls this before awaiting
 * `client.prompt`, the fold reconciles it away when the server's
 * `prompt.submitted` lands, and {@link OptimisticUserMessage.discard}
 * rolls it back on failure. Returns `null` when no folder is mounted yet.
 */
export function appendOptimisticUserMessage(
  events: EventHub,
  sessionId: string,
  text: string,
  attachments?: Message['attachments'],
  clientRequestId?: string,
  meta?: {
    readonly displayText?: string | undefined;
    readonly sessionMentions?: readonly NonNullable<Message['sessionMentions']>[number][] | undefined;
    readonly promptReferences?: readonly NonNullable<Message['promptReferences']>[number][] | undefined;
    readonly coordinationTargets?: readonly NonNullable<Message['coordinationTargets']>[number][] | undefined;
    readonly syntheticText?: boolean | undefined;
  },
): OptimisticUserMessage | null {
  const entry = hubThreadBucket(events).entries.get(sessionId);
  if (entry === undefined) return null;
  const folder = entry.folder;
  const id = folder.appendLocalUserMessage(sessionId, text, attachments, clientRequestId, meta);
  notifyThreadFolderChanged(events, sessionId);
  let discarded = false;
  return {
    id,
    discard(): void {
      if (discarded) return;
      discarded = true;
      if (folder.discardLocalMessage(id)) notifyThreadFolderChanged(events, sessionId);
    },
  };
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
  /**
   * Live items queued for the next flush. They are folded with ONE
   * `folder.applyBatch` per frame, so a touched message takes at most one
   * shell clone per frame however many deltas arrived. Urgent items flush
   * the queue synchronously (still in arrival order, urgent one included).
   */
  const pendingRef = useRef<StreamItem[]>([]);
  /** Highest non-plugin seq queued in `pendingRef` (duplicate guard pre-flush). */
  const pendingWatermarkRef = useRef(0);
  const sessionIdRef = useRef<string | null>(null);
  const olderRef = useRef<Message[]>([]);
  const olderPageSizesRef = useRef<number[]>([]);

  const cancelScheduledFlush = useCallback((): void => {
    flushPendingRef.current = false;
    if (flushRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(flushRafRef.current);
    }
    flushRafRef.current = null;
  }, []);

  /**
   * Fold every queued item into the folder as one batch and advance the
   * watermarks (including the shared cache entry's). Returns false when
   * there is no folder to fold into; queued items are dropped, matching
   * the previous apply-if-present behavior.
   */
  const drainPending = useCallback((): boolean => {
    const folder = folderRef.current;
    const items = pendingRef.current;
    pendingRef.current = [];
    pendingWatermarkRef.current = 0;
    if (folder === null) return false;
    if (items.length > 0) {
      folder.applyBatch(items);
      let watermark = watermarkRef.current;
      for (const item of items) {
        if (item.stream !== 'plugin' && item.seq > watermark) watermark = item.seq;
      }
      watermarkRef.current = watermark;
      const id = sessionIdRef.current;
      if (id !== null) {
        const cachedEntry = hubThreadBucket(events).entries.get(id);
        if (cachedEntry !== undefined && cachedEntry.folder === folder) {
          cachedEntry.watermark = watermark;
        }
      }
    }
    return true;
  }, [events]);

  const flushNow = useCallback((): void => {
    cancelScheduledFlush();
    const folder = folderRef.current;
    if (folder !== null && drainPending()) setMessages(folder.messages());
  }, [cancelScheduledFlush, drainPending]);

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
        flushNow();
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
      // Queued pre-load items are superseded by the snapshot + buffered
      // replay below; folding them into the new folder would double-apply.
      pendingRef.current = [];
      pendingWatermarkRef.current = 0;
      setLoading(true);
      try {
        // Local-first seed: start the snapshot fetch AND the bounded cache
        // read concurrently; paint the cached window instantly if it wins,
        // the snapshot (still loading-buffered) replaces it on arrival.
        const snapshotPromise = client.messagesSnapshot(id);
        const cachedPromise = withTimeout(
          shellOfflineCache().get(threadSeedKey(id), decodeStoredThreadWindow),
          THREAD_SEED_TIMEOUT_MS,
        );
        const cached = await cachedPromise;
        if (generation === generationRef.current && cached !== undefined && cached.messages.length > 0) {
          const seedFolder = createFolder(cached.messages.slice(-THREAD_SEED_MAX_MESSAGES));
          folderRef.current = seedFolder;
          setOwnerSessionId(id);
          setMessages(seedFolder.messages());
        }
        const { messages: base, seq } = await snapshotPromise;
        if (generation !== generationRef.current) return;

        const folder = createFolder(base);
        let watermark = Math.max(seq, maxMessageSeq(base));

        const replay: StreamItem[] = [];
        for (const item of bufferedRef.current) {
          if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
            bufferedRef.current = [];
            void load(id);
            return;
          }
          if (item.sessionId !== id) continue;
          if (item.stream !== 'plugin' && item.seq <= watermark) continue;
          replay.push(item);
          if (item.stream !== 'plugin') watermark = item.seq;
        }
        bufferedRef.current = [];
        folder.applyBatch(replay);

        folderRef.current = folder;
        watermarkRef.current = watermark;
        loadingRef.current = false;
        setCachedThread(events, id, { folder, watermark, dirty: false, stale: false });
        setOwnerSessionId(id);
        setMessages(folder.messages());
        setError(null);
        // Write-through for the next cold load (bounded, fire-and-forget).
        void shellOfflineCache()
          .set(threadSeedKey(id), {
            messages: folder.messages().slice(-THREAD_SEED_MAX_MESSAGES),
            seq: watermark,
          } satisfies StoredThreadWindow)
          .catch(() => false);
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
    pendingRef.current = [];
    pendingWatermarkRef.current = 0;
    sessionIdRef.current = sessionId;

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

    // Optimistic local echoes mutate the folder outside the stream; mirror
    // them into React state so the bubble (or its rollback) paints now.
    let bySession = threadFolderListeners.get(events);
    if (bySession === undefined) {
      bySession = new Map<string, Set<() => void>>();
      threadFolderListeners.set(events, bySession);
    }
    let listeners = bySession.get(sessionId);
    if (listeners === undefined) {
      listeners = new Set<() => void>();
      bySession.set(sessionId, listeners);
    }
    const onFolderChanged = (): void => {
      const folder = folderRef.current;
      if (folder !== null) setMessages(folder.messages());
    };
    listeners.add(onFolderChanged);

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
      // Queued-but-unflushed items already count for dedup: the watermark
      // only advances at flush time, so guard against both.
      const floor = Math.max(watermarkRef.current, pendingWatermarkRef.current);
      if (item.stream !== 'plugin' && item.seq <= floor) return;
      if (folderRef.current === null) return;
      pendingRef.current.push(item);
      if (item.stream !== 'plugin') pendingWatermarkRef.current = item.seq;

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
      listeners?.delete(onFolderChanged);
      unsubscribe();
      // Fold anything still queued into the folder (without a render) so the
      // cached entry stays consistent with its watermark after we leave;
      // dropping it would silently gap the transcript on cache reuse.
      drainPending();
      releaseSession();
      cancelScheduledFlush();
    };
  }, [cancelScheduledFlush, drainPending, events, load, scheduleFlush, sessionId]);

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
          // Bounded window: keep only the newest MAX_OLDER_PAGES pages /
          // MAX_OLDER_MESSAGES messages, truncating the oldest turns.
          const capped = mergeOlderPage(olderRef.current, page.messages, reset, olderPageSizesRef.current);
          olderRef.current = capped.messages;
          olderPageSizesRef.current = capped.pageSizes;
          setOlder(capped.messages);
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
    olderRef.current = [];
    olderPageSizesRef.current = [];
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

  // Memoized on the two inputs it derives from: unrelated re-renders (error/
  // loading toggles) must not re-run the O(older) overlap trim.
  const mergedMessages = useMemo(
    () => (older.length === 0 ? messages : mergeOlderMessages(older, messages)),
    [messages, older],
  );

  return {
    // Native `older` pages describe the same turns as the core fold; trim the
    // overlap so the boundary prompt is never shown twice.
    messages: !isCurrentSession ? [] : mergedMessages,
    loading: loading || awaitingNativeHistory || (sessionId !== null && !isCurrentSession && error === null),
    error,
    refresh,
    hasOlder: isCurrentSession ? hasOlder : false,
    loadingOlder: isCurrentSession ? loadingOlder : false,
    loadOlder,
  };
}

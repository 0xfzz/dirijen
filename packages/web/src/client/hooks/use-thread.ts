import type { Message, StreamItem } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { describeError, messagesDecoder } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BoundedLruCache } from '../lib/lru-cache.ts';
import { shellOfflineCache } from '../lib/offline-cache.ts';
import { createFolder, type Folder, maxMessageSeq } from '../thread/fold.ts';
import { assembleSnapshotMessages, mergeOlderPage } from '../thread/history-window.ts';
import { sanitizeMessagesForCache } from '../thread/offline-sanitize.ts';
import {
  publishThreadCoreMessages,
  publishThreadOlderMessages,
  setThreadLoaded,
  setThreadTranscript,
  useThreadMessages,
} from '../thread/thread-snapshot-store.ts';
import { type StreamLoaderToken, useStreamLoader } from '../thread/use-stream-loader.ts';
import type { EventHub } from './event-hub.ts';

export { MAX_OLDER_MESSAGES, MAX_OLDER_PAGES, mergeOlderPage } from '../thread/history-window.ts';

export type ThreadClient = Pick<SessionApi, 'messagesSnapshot' | 'nativeHistory'>;

export interface ThreadState {
  messages: readonly Message[];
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
  /** The server's retained event window already dropped the session's start. */
  truncated?: boolean | undefined;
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

/** Newest native-history pages and hard message bound live in history-window.ts. */
interface HubCacheBucket {
  readonly entries: BoundedLruCache<string, CachedThreadEntry>;
  readonly activeCounts: Map<string, number>;
}

const MAX_CACHED_THREADS = 8;
const threadCaches = new WeakMap<EventHub, HubCacheBucket>();

// The cache-policy helpers below are exported for unit tests of the
// inactive-entry stale/reload behavior; production callers are internal.
export function hubThreadBucket(events: EventHub): HubCacheBucket {
  let bucket = threadCaches.get(events);
  if (bucket === undefined) {
    const entries = new BoundedLruCache<string, CachedThreadEntry>({ maxEntries: MAX_CACHED_THREADS });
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
        for (const [, entry] of entries.entries()) entry.dirty = true;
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
  return entry;
}

export function setCachedThread(events: EventHub, sessionId: string, entry: CachedThreadEntry): void {
  const { entries } = hubThreadBucket(events);
  entries.set(sessionId, entry);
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

function isStoredThreadWindow(value: unknown): value is StoredThreadWindow {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return (
    typeof Reflect.get(value, 'seq') === 'number' &&
    Number.isFinite(Reflect.get(value, 'seq')) &&
    Array.isArray(Reflect.get(value, 'messages'))
  );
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
  // The canonical transcript store is the message-state owner: optimistic
  // mutations publish directly, with no folder-listener mirror to fan out.
  publishThreadCoreMessages(sessionId, folder.messages());
  let discarded = false;
  return {
    id,
    discard(): void {
      if (discarded) return;
      discarded = true;
      if (folder.discardLocalMessage(id)) {
        publishThreadCoreMessages(sessionId, folder.messages());
      }
    },
  };
}

type ThreadSnapshot = Awaited<ReturnType<ThreadClient['messagesSnapshot']>>;

const EMPTY_MESSAGES: readonly Message[] = [];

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
 *
 * Loading/generation/buffering lives in `useStreamLoader`; the folded folder
 * and native-history pages publish into the single transcript message store,
 * which this hook selects from rather than mirroring into local state.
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
  const [ownerSessionId, setOwnerSessionId] = useState<string | null>(null);
  const [coreTruncated, setCoreTruncated] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** The first native-history page for this session has settled (hit or miss). */
  const [olderReady, setOlderReady] = useState(false);
  const loadingOlderRef = useRef(false);
  const olderGenRef = useRef(0);
  const fallbackTriedRef = useRef<string | null>(null);

  const folderRef = useRef<Folder | null>(null);
  const watermarkRef = useRef(0);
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
  const releaseSessionRef = useRef<(() => void) | null>(null);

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
    if (folder !== null && drainPending()) {
      const id = sessionIdRef.current;
      if (id !== null) publishThreadCoreMessages(id, folder.messages());
    }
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

  const subscribeEvents = useCallback(
    (listener: (item: StreamItem) => void) => events.subscribe(listener),
    [events],
  );

  const activate = useCallback(
    (id: string | null): boolean | undefined => {
      cancelScheduledFlush();
      folderRef.current = null;
      watermarkRef.current = 0;
      pendingRef.current = [];
      pendingWatermarkRef.current = 0;
      sessionIdRef.current = id;
      olderRef.current = [];
      olderPageSizesRef.current = [];
      if (id === null) {
        setOwnerSessionId(null);
        setCoreTruncated(false);
        return false;
      }
      releaseSessionRef.current = acquireCachedSession(events, id);
      const cached = getCachedThread(events, id);
      if (cached !== undefined) {
        folderRef.current = cached.folder;
        watermarkRef.current = cached.watermark;
        setCoreTruncated(cached.truncated === true);
        setOwnerSessionId(id);
        setThreadLoaded(id, true);
        setThreadTranscript(id, { core: cached.folder.messages(), older: [] });
        return false;
      }
      setOwnerSessionId(null);
      setCoreTruncated(false);
      setThreadLoaded(id, false);
      setThreadTranscript(id, { core: [], older: [] });
      return true;
    },
    [cancelScheduledFlush, events],
  );

  const deactivate = useCallback(
    (id: string | null): void => {
      if (id === null) return;
      // Fold anything still queued into the folder (without a render) so the
      // cached entry stays consistent with its watermark after we leave;
      // dropping it would silently gap the transcript on cache reuse.
      drainPending();
      releaseSessionRef.current?.();
      releaseSessionRef.current = null;
      cancelScheduledFlush();
      pendingRef.current = [];
      pendingWatermarkRef.current = 0;
    },
    [cancelScheduledFlush, drainPending],
  );

  const beforeLoad = useCallback((): void => {
    cancelScheduledFlush();
    // Queued pre-load items are superseded by the snapshot + buffered replay
    // below; folding them into the new folder would double-apply.
    pendingRef.current = [];
    pendingWatermarkRef.current = 0;
  }, [cancelScheduledFlush]);

  const readSeed = useCallback(
    (id: string): Promise<unknown> =>
      withTimeout(
        shellOfflineCache().get(threadSeedKey(id), decodeStoredThreadWindow),
        THREAD_SEED_TIMEOUT_MS,
      ),
    [],
  );

  const paintSeed = useCallback((id: string, value: unknown, token: StreamLoaderToken): void => {
    if (!token.isCurrent() || !isStoredThreadWindow(value) || value.messages.length === 0) return;
    const seedFolder = createFolder(value.messages.slice(-THREAD_SEED_MAX_MESSAGES));
    folderRef.current = seedFolder;
    setOwnerSessionId(id);
    setThreadTranscript(id, { core: seedFolder.messages(), older: olderRef.current });
  }, []);

  const applySnapshot = useCallback(
    (
      id: string,
      snapshot: ThreadSnapshot,
      buffered: readonly StreamItem[],
      token: StreamLoaderToken,
    ): 'commit' | 'reload' => {
      if (!token.isCurrent()) return 'commit';
      // A lagged/reconnected reload can hit a truncated server window. Keep
      // the readable prefix already folded locally instead of dropping the
      // conversation to the retained tail.
      const previous = folderRef.current?.messages() ?? [];
      const { messages: initial } = assembleSnapshotMessages(
        previous,
        snapshot.messages,
        snapshot.truncated === true,
      );
      const folder = createFolder(initial);
      let watermark = Math.max(snapshot.seq, maxMessageSeq(initial));
      const replay: StreamItem[] = [];
      for (const item of buffered) {
        if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
          return 'reload';
        }
        if (item.sessionId !== id) continue;
        if (item.stream !== 'plugin' && item.seq <= watermark) continue;
        replay.push(item);
        if (item.stream !== 'plugin') watermark = item.seq;
      }
      folder.applyBatch(replay);

      folderRef.current = folder;
      watermarkRef.current = watermark;
      setCachedThread(events, id, {
        folder,
        watermark,
        truncated: snapshot.truncated === true,
        dirty: false,
        stale: false,
      });
      setCoreTruncated(snapshot.truncated === true);
      setOwnerSessionId(id);
      setThreadLoaded(id, true);
      publishThreadCoreMessages(id, folder.messages());
      // Write-through for the next cold load (bounded, fire-and-forget).
      void shellOfflineCache()
        .set(threadSeedKey(id), {
          messages: sanitizeMessagesForCache(folder.messages().slice(-THREAD_SEED_MAX_MESSAGES)),
          seq: watermark,
        } satisfies StoredThreadWindow)
        .catch(() => false);
      return 'commit';
    },
    [events],
  );

  const handleLiveItem = useCallback(
    (item: StreamItem, id: string): void => {
      if (item.sessionId !== id) return;
      // Queued-but-unflushed items already count for dedup: the watermark
      // only advances at flush time, so guard against both.
      const floor = Math.max(watermarkRef.current, pendingWatermarkRef.current);
      if (item.stream !== 'plugin' && item.seq <= floor) return;
      const folder = folderRef.current;
      if (folder === null) return;
      pendingRef.current.push(item);
      if (item.stream !== 'plugin') pendingWatermarkRef.current = item.seq;

      const isUrgent =
        (item.stream === 'agent' &&
          (item.event.type === 'turn.completed' ||
            item.event.type === 'error' ||
            item.event.type === 'permission.request' ||
            item.event.type === 'usage')) ||
        (item.stream === 'runtime' &&
          (item.event.type === 'session.state' ||
            item.event.type === 'prompt.submitted' ||
            item.event.type === 'prompt.dropped' ||
            item.event.type === 'session.rolledBack'));
      scheduleFlush(isUrgent);
    },
    [scheduleFlush],
  );

  const dropLaggedCache = useCallback(
    (id: string): void => {
      deleteCachedThread(events, id);
    },
    [events],
  );

  const loader = useStreamLoader<ThreadSnapshot>({
    key: sessionId,
    subscribe: subscribeEvents,
    load: (id) => client.messagesSnapshot(id),
    apply: applySnapshot,
    seed: readSeed,
    onSeed: paintSeed,
    onItem: handleLiveItem,
    onLagged: dropLaggedCache,
    activate,
    deactivate,
    onBeforeLoad: beforeLoad,
  });
  const { loading, error, reload, setError } = loader;

  const isCurrentSession = sessionId !== null && ownerSessionId === sessionId;
  const messages = useThreadMessages(sessionId ?? undefined, isCurrentSession);

  // Page the newest harness history in when an adopted session opens.
  const fetchOlder = useCallback(
    (id: string, from: string | undefined, reset: boolean): void => {
      if (!reset && loadingOlderRef.current) return;
      olderGenRef.current += 1;
      const generation = olderGenRef.current;
      loadingOlderRef.current = true;
      setLoadingOlder(true);
      void client
        .nativeHistory(id, from === undefined ? {} : { cursor: from })
        .then((page) => {
          if (generation !== olderGenRef.current) return;
          // Bounded window: keep only the newest MAX_OLDER_PAGES pages /
          // MAX_OLDER_MESSAGES messages, truncating the oldest turns. The
          // page bound must be large enough that normal sessions can page all
          // the way back to their first prompt (e.g. six pages of 40 msgs).
          const capped = mergeOlderPage(olderRef.current, page.messages, reset, olderPageSizesRef.current);
          olderRef.current = capped.messages;
          olderPageSizesRef.current = capped.pageSizes;
          publishThreadOlderMessages(id, capped.messages);
          setCursor(page.nextCursor);
          // A cursor that does not advance would otherwise leave "Load
          // earlier" forever fetching nothing new.
          const advanced = page.nextCursor !== undefined && page.nextCursor !== from;
          setHasOlder(advanced);
          setError(null);
        })
        .catch((caught: unknown) => {
          if (generation === olderGenRef.current) setError(describeError(caught));
        })
        .finally(() => {
          if (generation === olderGenRef.current) {
            loadingOlderRef.current = false;
            setLoadingOlder(false);
            setOlderReady(true);
          }
        });
    },
    [client, setError],
  );

  useEffect(() => {
    olderGenRef.current += 1;
    fallbackTriedRef.current = null;
    olderRef.current = [];
    olderPageSizesRef.current = [];
    if (sessionId !== null) publishThreadOlderMessages(sessionId, []);
    setCursor(undefined);
    setHasOlder(false);
    loadingOlderRef.current = false;
    setLoadingOlder(false);
    setOlderReady(false);
    if (sessionId !== null && adopted) fetchOlder(sessionId, undefined, true);
    return () => {
      olderGenRef.current += 1;
    };
  }, [adopted, fetchOlder, sessionId]);

  // A non-adopted session normally reads from the core log. If that bounded log
  // has already pruned its turns, the harness's own transcript is the only copy
  // left, so backfill from it — including when the retained tail is non-empty
  // (a working session still needs its earlier turns).
  useEffect(() => {
    if (sessionId === null || adopted || !nativeHistory) return;
    if (loading || !isCurrentSession) return;
    if (messages.length > 0 && !coreTruncated) return;
    if (fallbackTriedRef.current === sessionId) return;
    fallbackTriedRef.current = sessionId;
    fetchOlder(sessionId, undefined, true);
  }, [
    adopted,
    coreTruncated,
    fetchOlder,
    isCurrentSession,
    loading,
    messages.length,
    nativeHistory,
    sessionId,
  ]);

  const loadOlder = useCallback((): void => {
    if (sessionId !== null && hasOlder && !loadingOlderRef.current) {
      fetchOlder(sessionId, cursor, false);
    }
  }, [cursor, fetchOlder, hasOlder, sessionId]);

  const refresh = useCallback((): void => {
    if (sessionId !== null) reload();
  }, [reload, sessionId]);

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

  const visibleMessages = isCurrentSession ? messages : EMPTY_MESSAGES;

  return {
    // Native `older` pages describe the same turns as the core fold; the store
    // composes them with overlap trimmed so the boundary prompt is never twice.
    messages: visibleMessages,
    loading: loading || awaitingNativeHistory || (sessionId !== null && !isCurrentSession && error === null),
    error,
    refresh,
    hasOlder: isCurrentSession ? hasOlder : false,
    loadingOlder: isCurrentSession ? loadingOlder : false,
    loadOlder,
  };
}

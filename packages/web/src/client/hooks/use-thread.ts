import type { Message, StreamItem } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createFolder, type Folder, maxMessageSeq } from '../thread/fold.ts';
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
    [client],
  );

  useEffect(() => {
    folderRef.current = null;
    watermarkRef.current = 0;
    bufferedRef.current = [];
    setOwnerSessionId(null);
    setMessages([]);
    setError(null);

    if (sessionId === null) {
      generationRef.current += 1;
      loadingRef.current = false;
      setLoading(false);
      return;
    }

    void load(sessionId);

    return events.subscribe((item: StreamItem) => {
      if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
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
      if (item.stream !== 'plugin') watermarkRef.current = item.seq;
      setMessages(folder.messages());
    });
  }, [events, load, sessionId]);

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
          if (generation === olderGenRef.current) setLoadingOlder(false);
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

  return {
    messages: !isCurrentSession ? [] : older.length === 0 ? messages : [...older, ...messages],
    loading: loading || (sessionId !== null && !isCurrentSession && error === null),
    error,
    refresh,
    hasOlder: isCurrentSession ? hasOlder : false,
    loadingOlder: isCurrentSession ? loadingOlder : false,
    loadOlder,
  };
}

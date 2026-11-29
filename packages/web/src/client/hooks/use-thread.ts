import { useCallback, useEffect, useRef, useState } from 'react';
import type { Message, StreamItem } from '../../shared/api.ts';
import type { WireClient } from '../lib/api.ts';
import type { EventHub } from './event-hub.ts';
import { describeError } from './errors.ts';
import { createFolder, maxMessageSeq, type Folder } from '../thread/fold.ts';

export interface ThreadState {
  messages: Message[];
  loading: boolean;
  error: string | null;
  /** Re-read `messages()`. Used after a send and after a rollback/lag. */
  refresh: () => void;
}

/**
 * The active transcript.
 *
 * The thread is rebuilt from `messages()` (core's projection) and then kept
 * live by folding stream events onto it:
 *
 *   - the seed sets a `seq` watermark; an event at or below it is already in the
 *     seed and is dropped, so a re-render or reconnect cannot double-apply;
 *   - while a (re)load is in flight every event is dropped, because the load is
 *     about to replace the whole transcript — again, no duplicates;
 *   - every `turn.completed` schedules one re-sync, so the settled projection
 *     (not the fold) is what remains after a turn, and any gap the live fold
 *     could not close is closed there.
 */
export function useThread(
  client: WireClient,
  events: EventHub,
  sessionId: string | null,
): ThreadState {
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const folderRef = useRef<Folder | null>(null);
  const watermarkRef = useRef(0);
  const generationRef = useRef(0);
  const loadingRef = useRef(false);
  const resyncRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(
    async (id: string): Promise<void> => {
      const generation = generationRef.current + 1;
      generationRef.current = generation;
      loadingRef.current = true;
      setLoading(true);
      try {
        const base = await client.messages(id);
        if (generation !== generationRef.current) return;
        const folder = createFolder(base);
        folderRef.current = folder;
        watermarkRef.current = Math.max(maxMessageSeq(base), events.status().lastSeq);
        setMessages(folder.messages());
        setError(null);
      } catch (caught) {
        if (generation !== generationRef.current) return;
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
    if (sessionId === null) {
      generationRef.current += 1;
      folderRef.current = null;
      watermarkRef.current = 0;
      loadingRef.current = false;
      setMessages([]);
      setError(null);
      setLoading(false);
      return;
    }

    void load(sessionId);

    const scheduleResync = (): void => {
      if (resyncRef.current !== null) clearTimeout(resyncRef.current);
      resyncRef.current = setTimeout(() => {
        resyncRef.current = null;
        void load(sessionId);
      }, 120);
    };

    const unsubscribe = events.subscribe((item: StreamItem) => {
      if (item.sessionId !== sessionId) return;
      if (item.stream === 'runtime') {
        const type = item.event.type;
        if (type === 'session.rolledBack' || type === 'stream.lagged') {
          scheduleResync();
          return;
        }
      }
      if (loadingRef.current) return;
      if (item.seq <= watermarkRef.current) return;
      const folder = folderRef.current;
      if (folder === null) return;
      folder.apply(item);
      watermarkRef.current = item.seq;
      setMessages(folder.messages());
      if (item.stream === 'agent' && item.event.type === 'turn.completed') scheduleResync();
    });

    return () => {
      unsubscribe();
      if (resyncRef.current !== null) {
        clearTimeout(resyncRef.current);
        resyncRef.current = null;
      }
    };
  }, [events, load, sessionId]);

  const refresh = useCallback((): void => {
    if (sessionId !== null) void load(sessionId);
  }, [load, sessionId]);

  return { messages, loading, error, refresh };
}

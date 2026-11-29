import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdapterSummary, Session, StreamItem, Workspace } from '../../shared/api.ts';
import type { WireClient } from '../lib/api.ts';
import type { EventHub } from './event-hub.ts';
import { describeError } from './errors.ts';

export interface SessionsState {
  sessions: Session[];
  workspaces: Workspace[];
  adapters: AdapterSummary[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * The conversation list, its workspaces and the installed adapters.
 *
 * Loaded once, then kept fresh from the live stream: every `session.*` and
 * `attention.*` runtime event schedules a coalesced reload, so a turn that
 * starts in another tab (or a session state that flips to `done`) shows up
 * without a manual refresh. The reload is coalesced because a single turn emits
 * many state events and the list only needs to converge, not to track each one.
 */
export function useSessions(client: WireClient, events: EventHub): SessionsState {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [adapters, setAdapters] = useState<AdapterSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<void> => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    try {
      const info = await client.info();
      const [list, spaces] = await Promise.all([
        client.sessions({ archived: false }),
        client.workspaces(),
      ]);
      if (generation !== generationRef.current) return;
      setAdapters(info.adapters);
      setSessions(list);
      setWorkspaces(spaces);
      setError(null);
    } catch (caught) {
      if (generation !== generationRef.current) return;
      setError(describeError(caught));
    } finally {
      if (generation === generationRef.current) setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const schedule = (): void => {
      if (timerRef.current !== null) return;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void load();
      }, 60);
    };
    return events.subscribe((item: StreamItem) => {
      if (item.stream !== 'runtime') return;
      const type = item.event.type;
      if (
        type === 'stream.lagged' ||
        type.startsWith('session.') ||
        type.startsWith('attention.')
      ) {
        schedule();
      }
    });
  }, [events, load]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const refresh = useCallback((): void => {
    void load();
  }, [load]);

  return { sessions, workspaces, adapters, loading, error, refresh };
}

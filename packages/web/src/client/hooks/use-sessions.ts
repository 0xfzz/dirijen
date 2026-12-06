import type { AdapterSummary, Session, StreamItem, Usage, Workspace } from '@dirijen/web-sdk';
import type { SessionApi, SystemApi, WorkspaceApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { forgetSessionTitle } from '../sidebar/session-title.ts';
import type { EventHub } from './event-hub.ts';

export type SessionsClient = Pick<SystemApi, 'info'> &
  Pick<SessionApi, 'sessions' | 'session'> &
  Pick<WorkspaceApi, 'workspaces'>;

export interface SessionsState {
  /** Active (non-archived) conversations, newest updated first. */
  sessions: Session[];
  /** Archived conversations, newest updated first. */
  archivedSessions: Session[];
  workspaces: Workspace[];
  adapters: AdapterSummary[];
  /** Server's default working directory (`info.cwd`). */
  serverCwd: string;
  loading: boolean;
  error: string | null;
  refresh: () => void;
  upsertSession: (session: Session) => void;
  removeSession: (sessionId: string) => void;
  upsertWorkspace: (workspace: Workspace) => void;
  removeWorkspace: (workspaceId: string) => void;
}

function byNewest(a: Session, b: Session): number {
  return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
}

/** A `usage` event is partial; merge it over the last live reading. */
function patchUsage(session: Session, usage: Usage | null | undefined): Session | null {
  if (usage === null || usage === undefined) return null;
  return { ...session, usage: { ...session.usage, ...usage } };
}

function patchSessionFromEvent(session: Session, item: StreamItem): Session | null {
  if (item.stream === 'runtime') {
    const event = item.event;
    switch (event.type) {
      case 'session.state':
        return { ...session, state: event.state as Session['state'], updatedAt: item.at };
      case 'session.model': {
        const next: Session = { ...session, updatedAt: item.at };
        if (event.model === null) delete next.model;
        else next.model = event.model;
        return next;
      }
      case 'session.mode': {
        const next: Session = { ...session, updatedAt: item.at };
        if (event.permissionMode === null) delete next.permissionMode;
        else next.permissionMode = event.permissionMode;
        return next;
      }
      case 'session.commands':
        return { ...session, commands: event.commands, updatedAt: item.at };
      case 'session.mcpServers':
        return { ...session, mcpStatus: event.servers, updatedAt: item.at };
      case 'session.config': {
        const currentOptions = session.configOptions ?? [];
        const idx = currentOptions.findIndex((opt) => opt.id === event.key);
        if (idx < 0) return null;
        const nextOptions = currentOptions.slice();
        const existing = nextOptions[idx] as NonNullable<Session['configOptions']>[number];
        nextOptions[idx] = { ...existing, current: event.value };
        return { ...session, configOptions: nextOptions, updatedAt: item.at };
      }
      case 'session.closed':
        return { ...session, state: 'exited', updatedAt: item.at };
      case 'prompt.submitted':
        return { ...session, updatedAt: item.at };
      default:
        return null;
    }
  }

  if (item.stream !== 'agent') return null;

  const event = item.event;
  switch (event.type) {
    case 'session.started': {
      const next: Session = {
        ...session,
        nativeId: event.sessionId,
        updatedAt: item.at,
      };
      if (event.model !== undefined) next.activeModel = event.model;
      if (event.modes !== undefined) {
        if (event.modes.current !== undefined) next.modeCurrent = event.modes.current;
        next.availableModes = event.modes.available;
      }
      return next;
    }
    case 'session.info': {
      if (event.title === undefined || session.titleSource === 'user') return null;
      return { ...session, title: event.title, titleSource: 'harness', updatedAt: item.at };
    }
    case 'commands':
      return { ...session, commands: event.commands, updatedAt: item.at };
    case 'config':
      return { ...session, configOptions: event.options, updatedAt: item.at };
    case 'turn.completed': {
      const touched = { ...session, updatedAt: item.at };
      return event.usage === undefined ? touched : patchUsage(touched, event.usage);
    }
    case 'usage': {
      const { type: _type, ...usage } = event;
      return patchUsage(session, usage);
    }
    case 'compaction':
      return event.status === 'completed' && event.tokensAfter !== undefined
        ? patchUsage(session, { contextTokens: event.tokensAfter })
        : null;
    default:
      return null;
  }
}

/**
 * The conversation list, its workspaces and the installed adapters.
 *
 * Loaded once, then patched synchronously on every live SSE frame (both
 * `runtime` and `agent` events) and on direct mutation responses, so state,
 * title, model, mode, config, and commands update immediately with zero
 * debounce or polling roundtrips.
 */
export function useSessions(client: SessionsClient, events: EventHub): SessionsState {
  const [allSessions, setAllSessions] = useState<Session[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [adapters, setAdapters] = useState<AdapterSummary[]>([]);
  const [serverCwd, setServerCwd] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const generationRef = useRef(0);
  const loadingRef = useRef(false);
  const bufferedRef = useRef<StreamItem[]>([]);
  const sessionsRef = useRef<Session[]>([]);
  const workspacesRef = useRef<Workspace[]>([]);
  sessionsRef.current = allSessions;
  workspacesRef.current = workspaces;

  const upsertSession = useCallback((session: Session): void => {
    setAllSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === session.id);
      if (idx < 0) return [session, ...prev];
      const next = prev.slice();
      next[idx] = session;
      return next;
    });
  }, []);

  const removeSession = useCallback((sessionId: string): void => {
    setAllSessions((prev) => prev.filter((s) => s.id !== sessionId));
  }, []);

  const upsertWorkspace = useCallback((workspace: Workspace): void => {
    setWorkspaces((prev) => {
      const idx = prev.findIndex((w) => w.id === workspace.id);
      if (idx < 0) return [...prev, workspace];
      const next = prev.slice();
      next[idx] = workspace;
      return next;
    });
  }, []);

  const removeWorkspace = useCallback((workspaceId: string): void => {
    setWorkspaces((prev) => prev.filter((w) => w.id !== workspaceId));
    setAllSessions((prev) => prev.filter((s) => s.workspaceId !== workspaceId));
  }, []);

  const fetchCreated = useCallback(
    (sessionId: string): void => {
      void client
        .session(sessionId)
        .then((created) => {
          upsertSession(created);
          if (!workspacesRef.current.some((w) => w.id === created.workspaceId)) {
            void client
              .workspaces()
              .then(setWorkspaces)
              .catch(() => {});
          }
        })
        .catch(() => {});
    },
    [client, upsertSession],
  );

  const applyEvent = useCallback(
    (item: StreamItem, list: Session[]): { next: Session[]; changed: boolean } => {
      if (item.stream === 'runtime' && item.event.type === 'session.deleted') {
        const deletedId = item.event.sessionId;
        const filtered = list.filter((s) => s.id !== deletedId);
        return { next: filtered, changed: filtered.length !== list.length };
      }

      if (item.stream === 'runtime' && item.event.type === 'session.created') {
        const createdId = item.event.sessionId;
        if (!list.some((s) => s.id === createdId)) fetchCreated(createdId);
        return { next: list, changed: false };
      }

      const targetId = item.sessionId;
      if (!targetId) return { next: list, changed: false };
      const idx = list.findIndex((s) => s.id === targetId);
      if (idx < 0) return { next: list, changed: false };

      const patched = patchSessionFromEvent(list[idx] as Session, item);
      if (patched === null) return { next: list, changed: false };
      const next = list.slice();
      next[idx] = patched;
      return { next, changed: true };
    },
    [fetchCreated],
  );

  const load = useCallback(async (): Promise<void> => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    loadingRef.current = true;
    bufferedRef.current = [];
    try {
      const [info, all, spaces] = await Promise.all([client.info(), client.sessions(), client.workspaces()]);
      if (generation !== generationRef.current) return;

      let merged = all;
      for (const item of bufferedRef.current) {
        if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
          bufferedRef.current = [];
          void load();
          return;
        }
        const applied = applyEvent(item, merged);
        if (applied.changed) merged = applied.next;
      }
      bufferedRef.current = [];
      loadingRef.current = false;

      setAdapters(info.adapters);
      setServerCwd(info.cwd);
      setAllSessions(merged);
      setWorkspaces(spaces);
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
  }, [applyEvent, client]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return events.subscribe((item: StreamItem) => {
      if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
        void load();
        return;
      }
      if (loadingRef.current) {
        bufferedRef.current.push(item);
        return;
      }
      if (item.stream === 'runtime' && item.event.type === 'session.created') {
        const createdId = item.event.sessionId;
        if (!sessionsRef.current.some((s) => s.id === createdId)) {
          forgetSessionTitle(createdId);
          fetchCreated(createdId);
        }
        return;
      }
      if (item.stream === 'runtime' && item.event.type === 'session.deleted') {
        forgetSessionTitle(item.event.sessionId);
      }
      setAllSessions((prev) => {
        const applied = applyEvent(item, prev);
        return applied.changed ? applied.next : prev;
      });
    });
  }, [applyEvent, events, fetchCreated, load]);

  const { sessions, archivedSessions } = useMemo(() => {
    const live: Session[] = [];
    const archived: Session[] = [];
    for (const item of allSessions) {
      if (item.archived === true) archived.push(item);
      else live.push(item);
    }
    live.sort(byNewest);
    archived.sort(byNewest);
    return { sessions: live, archivedSessions: archived };
  }, [allSessions]);

  const refresh = useCallback((): void => {
    void load();
  }, [load]);

  return {
    sessions,
    archivedSessions,
    workspaces,
    adapters,
    serverCwd,
    loading,
    error,
    refresh,
    upsertSession,
    removeSession,
    upsertWorkspace,
    removeWorkspace,
  };
}

import type {
  AdapterSummary,
  Pane,
  QuotaWindow,
  Session,
  StreamItem,
  Usage,
  Workspace,
} from '@dirijen/web-sdk';
import type { AdapterApi, PaneApi, SessionApi, SystemApi, WorkspaceApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { adapterMetaRegistry } from '../lib/harness-meta.tsx';
import { applyQuotaEvent } from '../lib/quota.ts';
import { forgetSessionTitle } from '../sidebar/session-title.ts';
import type { EventHub } from './event-hub.ts';

export type SessionsClient = Pick<SystemApi, 'info'> &
  Pick<SessionApi, 'sessions' | 'session'> &
  Pick<WorkspaceApi, 'workspaces'> &
  Pick<PaneApi, 'panes'> &
  Pick<AdapterApi, 'adapters'>;

export interface SessionsState {
  /** Active (non-archived) conversations, newest updated first. */
  sessions: Session[];
  /** Archived conversations, newest updated first. */
  archivedSessions: Session[];
  workspaces: Workspace[];
  panes: Pane[];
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
  upsertPane: (pane: Pane) => void;
  removePane: (paneId: string) => void;
}

function byNewest(a: Session, b: Session): number {
  return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
}

/**
 * A `usage` event is partial; merge it over the last live reading.
 *
 * Absent fields are NOT readings of zero — a spec rule can list a field it could
 * not read, and the resulting `undefined` must not erase a figure an earlier
 * report established. This is the same rule core applies on the server; the two
 * halves of the meter have to agree or the pill contradicts `/api/sessions`.
 */
function patchUsage(session: Session, usage: Usage | null | undefined): Session | null {
  if (usage === null || usage === undefined) return null;
  const reported: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(usage)) {
    if (value !== undefined) reported[field] = value;
  }
  if (Object.keys(reported).length === 0) return null;
  return { ...session, usage: { ...session.usage, ...(reported as Usage) } };
}

/**
 * A `quota` event is ONE billing/quota window (the provider's usage
 * limits, not the context window); merge it into that window's reading by the
 * same identity and partial-merge rule core applies on the server.
 */
function patchQuota(session: Session, window: QuotaWindow): Session | null {
  const quota = applyQuotaEvent(session.quota, window);
  return quota === null ? null : { ...session, quota };
}

/**
 * Whether opening this session should warm its harness process up to learn
 * the facts a snapshot may not carry: the command catalogue, MCP status, the
 * context window — and the thinking-level catalogue.
 *
 * `availableEfforts` ABSENT (as opposed to `[]`) is the tell for the last
 * one: sessions persisted before effort existed have no such field at all,
 * and `[]` means "learned — this model offers no levels". A fully-hydrated
 * legacy session would otherwise never re-ask the harness, and its effort
 * pill would stay hidden until the next turn happened to re-announce the
 * config. `effortLearnable` is the caller's adapter check (effort declared,
 * no statically declared levels — those render from the declaration and
 * never need learning), so harnesses that cannot report levels are not
 * warmed up pointlessly on every load. The parameter type is deliberately
 * structural with the field optional: legacy snapshots really lack it.
 */
export function sessionNeedsWarmup(
  session: Pick<Session, 'commands' | 'mcpStatus' | 'usage'> & {
    availableEfforts?: Session['availableEfforts'];
  },
  effortLearnable: boolean,
): boolean {
  return (
    session.commands.length === 0 ||
    session.mcpStatus === undefined ||
    session.usage?.contextWindow === undefined ||
    (effortLearnable && session.availableEfforts === undefined)
  );
}

/** Pure fold of one stream item into the cached session (null = no change). */
export function patchSessionFromEvent(session: Session, item: StreamItem): Session | null {
  if (item.stream === 'runtime') {
    const event = item.event;
    switch (event.type) {
      case 'session.state':
        return { ...session, state: event.state as Session['state'], updatedAt: item.at };
      case 'session.model': {
        const next: Session = { ...session, updatedAt: item.at };
        if (event.model === null) delete next.model;
        else next.model = event.model;
        // A report from the previous turn describes the OLD model. Keep the
        // selection, drop the stale claim until the harness reports again.
        delete next.activeModel;
        // The learned effort catalogue is a per-model fact on the client
        // too: levels learned under the old model must not be offered (or
        // validated against) under the new one. The next config fold
        // re-teaches them; `[]` (not absent) keeps the selection itself.
        next.availableEfforts = [];
        delete next.activeEffort;
        // The window size belongs to the model, not the conversation. This
        // frame may reach us before the setModel response, so clear it here too.
        if (next.usage?.contextWindow !== undefined) {
          const { contextWindow: _old, ...rest } = next.usage;
          next.usage = Object.keys(rest).length === 0 ? undefined : rest;
        }
        return next;
      }
      case 'session.mode': {
        const next: Session = { ...session, updatedAt: item.at };
        if (event.permissionMode === null) delete next.permissionMode;
        else next.permissionMode = event.permissionMode;
        delete next.modeCurrent;
        return next;
      }
      case 'session.effort': {
        const next: Session = { ...session, updatedAt: item.at };
        if (event.effort === null) delete next.effort;
        else next.effort = event.effort;
        // Same rule as model/mode: the report describes the previous setting.
        delete next.activeEffort;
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
    case 'config': {
      // Mirror core's derivation: the thought option is the effort catalogue
      // for the current model, so the pill tracks model switches even before
      // a snapshot catches up. No thought option clears both facts.
      const thought = event.options.find((option) => option.category === 'thought');
      const next: Session = { ...session, configOptions: event.options, updatedAt: item.at };
      if (thought?.type === 'select') {
        next.availableEfforts = (thought.choices ?? []).map((choice) => ({
          id: choice.value,
          ...(choice.name !== choice.value ? { name: choice.name } : {}),
        }));
      } else if (thought !== undefined && typeof thought.current === 'string' && thought.current !== '') {
        next.availableEfforts = [{ id: thought.current }];
      } else {
        next.availableEfforts = [];
      }
      if (thought !== undefined && typeof thought.current === 'string' && thought.current !== '') {
        next.activeEffort = thought.current;
      } else {
        delete next.activeEffort;
      }
      return next;
    }
    case 'turn.completed': {
      const touched = { ...session, updatedAt: item.at };
      // Keep the client and core in step: a cancelled turn's final usage is not
      // a new measurement, even if the harness sends zeros with its abort.
      if (event.stopReason === 'cancelled') return touched;
      return event.usage === undefined ? touched : patchUsage(touched, event.usage);
    }
    case 'usage': {
      const { type: _type, ...usage } = event;
      return patchUsage(session, usage);
    }
    case 'quota': {
      const { type: _type, ...window } = event;
      return patchQuota(session, window);
    }
    case 'compaction': {
      if (event.status !== 'completed') return null;
      if (event.tokensAfter !== undefined) return patchUsage(session, { contextTokens: event.tokensAfter });
      // Mirror core: no fresh reading means the held figure is the known-stale
      // pre-compaction size. Clear it until the next usage report lands.
      if (session.usage?.contextTokens === undefined) return null;
      const { contextTokens: _stale, ...rest } = session.usage;
      return {
        ...session,
        usage: Object.keys(rest).length === 0 ? undefined : rest,
        updatedAt: item.at,
      };
    }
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
  const [panes, setPanes] = useState<Pane[]>([]);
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

  /**
   * Harness identity is decoration: one cheap list call refreshes the picker rows
   * AND the glyph/label registry, and a failure is swallowed so a host without the
   * adapter control plane still boots.
   */
  const refreshAdapters = useCallback(async (): Promise<void> => {
    try {
      const rows = await client.adapters();
      setAdapters(rows);
      adapterMetaRegistry.hydrate(
        rows.map((row) => ({
          id: row.id,
          label: row.name,
          // The wire decorates each adapter with icon URLs; the protocol type does
          // not carry them, so read the additive field defensively.
          iconUrls: (row as { iconUrls?: { light: string; dark: string } | null }).iconUrls ?? null,
        })),
      );
    } catch {
      // Keep the labels we already have.
    }
  }, [client]);

  const upsertSession = useCallback((session: Session): void => {
    setAllSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === session.id);
      if (idx < 0) return [session, ...prev];
      // A snapshot produced BEFORE a live patch already applied here must not
      // regress it: create-then-prompt flows hand back the pre-prompt object
      // (state `idle`) after the prompt already patched in `working`.
      if ((prev[idx]?.updatedAt ?? 0) > (session.updatedAt ?? 0)) return prev;
      const next = prev.slice();
      next[idx] = session;
      return next;
    });
  }, []);

  const removeSession = useCallback((sessionId: string): void => {
    setAllSessions((prev) => prev.filter((s) => s.id !== sessionId));
    setPanes((prev) =>
      prev.map((p) =>
        p.sessionIds.includes(sessionId) || p.settings?.slots?.includes(sessionId)
          ? {
              ...p,
              sessionIds: p.sessionIds.filter((id) => id !== sessionId),
              ...(p.settings
                ? {
                    settings: {
                      ...p.settings,
                      ...(p.settings.slots
                        ? { slots: p.settings.slots.map((id) => (id === sessionId ? null : id)) }
                        : {}),
                      ...(p.settings.maximizedSessionId === sessionId
                        ? { maximizedSessionId: undefined }
                        : {}),
                    },
                  }
                : {}),
            }
          : p,
      ),
    );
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

  const upsertPane = useCallback((pane: Pane): void => {
    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === pane.id);
      if (idx < 0) return [...prev, pane];
      const next = prev.slice();
      next[idx] = pane;
      return next;
    });
  }, []);

  const removePane = useCallback((paneId: string): void => {
    setPanes((prev) => prev.filter((p) => p.id !== paneId));
  }, []);

  const removeWorkspace = useCallback((workspaceId: string): void => {
    setWorkspaces((prev) => prev.filter((w) => w.id !== workspaceId));
    const removedIds = new Set(
      sessionsRef.current.filter((s) => s.workspaceId === workspaceId).map((s) => s.id),
    );
    setAllSessions((prev) => prev.filter((s) => s.workspaceId !== workspaceId));
    if (removedIds.size > 0) {
      setPanes((prev) =>
        prev.map((p) => ({
          ...p,
          sessionIds: p.sessionIds.filter((id) => !removedIds.has(id)),
          ...(p.settings?.slots
            ? {
                settings: {
                  ...p.settings,
                  slots: p.settings.slots.map((id) => (id && removedIds.has(id) ? null : id)),
                },
              }
            : {}),
        })),
      );
    }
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
      const [info, all, spaces, topPanes] = await Promise.all([
        client.info(),
        client.sessions(),
        client.workspaces(),
        client.panes(),
      ]);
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
      // Paint labels immediately from the info frame, then refine with icons.
      adapterMetaRegistry.hydrate(info.adapters.map((adapter) => ({ id: adapter.id, label: adapter.name })));
      void refreshAdapters();
      setServerCwd(info.cwd);
      setAllSessions(merged);
      setWorkspaces(spaces);
      setPanes(topPanes);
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
  }, [applyEvent, client, refreshAdapters]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return events.subscribe((item: StreamItem) => {
      // Pane frames are live-only and global: apply them immediately, even while a
      // session reload is in flight, so an open `/pane/<id>` view follows every
      // mutation from other tabs, devices, or plugins.
      if (item.stream === 'pane') {
        if (item.event.type === 'pane.deleted') removePane(item.paneId);
        else upsertPane(item.event.pane);
        return;
      }
      if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
        void load();
        return;
      }
      // A harness installed, reloaded, or removed anywhere: its glyph, label, and
      // picker row follow immediately, with no reload and no restart.
      if (
        item.stream === 'runtime' &&
        (item.event.type === 'adapter.registered' || item.event.type === 'adapter.unregistered')
      ) {
        if (item.event.type === 'adapter.unregistered') {
          adapterMetaRegistry.remove(item.event.adapterId);
        }
        void refreshAdapters();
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
  }, [applyEvent, events, fetchCreated, load, refreshAdapters, removePane, upsertPane]);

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
    panes,
    adapters,
    serverCwd,
    loading,
    error,
    refresh,
    upsertSession,
    removeSession,
    upsertWorkspace,
    removeWorkspace,
    upsertPane,
    removePane,
  };
}

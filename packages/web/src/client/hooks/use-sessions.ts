import type { AdapterSummary, Pane, Session, StreamItem, Workspace } from '@dirijen/web-sdk';
import type { AdapterApi, PaneApi, SessionApi, SystemApi, WorkspaceApi } from '@dirijen/web-sdk/client';
import { type BootstrapResponse, bootstrapDecoder } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { adapterMetaRegistry } from '../lib/harness-meta.tsx';
import { shellOfflineCache } from '../lib/offline-cache.ts';
import {
  patchSessionFromEvent,
  readIconUrls,
  removeSessionFromPanes,
  removeSessionsFromPanes,
  upsertRowById,
} from '../lib/session-event-fold.ts';
import { SessionsStore } from '../lib/sessions-store.ts';
import { useObjectIdentityKey } from '../lib/use-object-identity-key.ts';
import { forgetSessionTitle } from '../sidebar/session-title.ts';
import { type StreamLoaderToken, useStreamLoader } from '../thread/use-stream-loader.ts';
import type { EventHub } from './event-hub.ts';

export { patchSessionFromEvent, sessionNeedsWarmup, sessionWarmupKey } from '../lib/session-event-fold.ts';
export { SessionsStore, useSession, useSessionIds, useSessionList } from '../lib/sessions-store.ts';

export type SessionsClient = Pick<SystemApi, 'info' | 'bootstrap'> & {
  systemBootstrap?: SystemApi['bootstrap'];
} & Pick<SessionApi, 'sessions' | 'session'> &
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

interface BootSnapshot {
  readonly info: BootstrapResponse['info'];
  readonly all: BootstrapResponse['sessions'];
  readonly spaces: BootstrapResponse['workspaces'];
  readonly topPanes: BootstrapResponse['panes'];
}

function isRuntimeLagged(item: StreamItem): boolean {
  return item.stream === 'runtime' && item.event.type === 'stream.lagged';
}

/**
 * The conversation list, its workspaces and the installed adapters.
 *
 * Loaded once, then patched synchronously on every live SSE frame (both
 * `runtime` and `agent` events) and on direct mutation responses, so state,
 * title, model, mode, config, and commands update immediately with zero
 * debounce or polling roundtrips. Generation/buffering/lagged reload are owned
 * by the shared `useStreamLoader` state machine.
 */
export function useSessions(client: SessionsClient, events: EventHub): SessionsState {
  // Normalized collection (roadmap 1.4.2): SSE patches mutate one map entry
  // instead of cloning the whole list. This root hook subscribes through the
  // store's any-session bridge because its return shape embeds whole derived
  // arrays; per-row consumers can bypass it with `useSession(store, id)`.
  const [sessionsStore] = useState(() => new SessionsStore());
  const partitions = useSyncExternalStore(
    (listener) => sessionsStore.subscribeAnySession(listener),
    () => sessionsStore.getPartitionsSnapshot(),
    () => sessionsStore.getPartitionsSnapshot(),
  );
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [panes, setPanes] = useState<Pane[]>([]);
  const [adapters, setAdapters] = useState<AdapterSummary[]>([]);
  const [serverCwd, setServerCwd] = useState('');
  const [bootSettled, setBootSettled] = useState(false);
  const streamKey = useObjectIdentityKey(client, events);

  // Panes reconcile from snapshots (boot load + SSE-reconnect refresh) and
  // live frames; sequence stamps keep a slow snapshot response from
  // overwriting a fresher frame/refresh that landed while it was in flight.
  const panesFetchSeqRef = useRef(0);
  const appliedPanesSeqRef = useRef(0);
  const bootPanesSeqRef = useRef(0);
  const networkSettledRef = useRef(false);
  const applyPanesSnapshot = useCallback((seq: number, next: Pane[]): void => {
    if (seq < appliedPanesSeqRef.current) return;
    appliedPanesSeqRef.current = seq;
    setPanes(next);
  }, []);
  const invalidatePanesSnapshots = useCallback((): void => {
    appliedPanesSeqRef.current = ++panesFetchSeqRef.current;
  }, []);
  const workspacesRef = useRef<Workspace[]>([]);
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
          iconUrls: readIconUrls(row),
        })),
      );
    } catch {
      // Keep the labels we already have.
    }
  }, [client]);

  const upsertSession = useCallback(
    (session: Session): void => {
      // The store keeps the stale-snapshot guard: a snapshot produced BEFORE
      // a live patch already applied must not regress it (create-then-prompt
      // flows hand back the pre-prompt object after `working` patched in).
      sessionsStore.upsert(session);
    },
    [sessionsStore],
  );

  const removeSession = useCallback(
    (sessionId: string): void => {
      sessionsStore.remove(sessionId);
      setPanes((prev) => removeSessionFromPanes(prev, sessionId));
    },
    [sessionsStore],
  );

  const upsertWorkspace = useCallback((workspace: Workspace): void => {
    setWorkspaces((prev) => upsertRowById(prev, workspace));
  }, []);

  const upsertPane = useCallback(
    (pane: Pane): void => {
      invalidatePanesSnapshots();
      setPanes((prev) => upsertRowById(prev, pane));
    },
    [invalidatePanesSnapshots],
  );

  const removePane = useCallback(
    (paneId: string): void => {
      invalidatePanesSnapshots();
      setPanes((prev) => prev.filter((p) => p.id !== paneId));
    },
    [invalidatePanesSnapshots],
  );

  const removeWorkspace = useCallback(
    (workspaceId: string): void => {
      setWorkspaces((prev) => prev.filter((w) => w.id !== workspaceId));
      const removedIds = new Set(
        sessionsStore
          .getSnapshot()
          .filter((s) => s.workspaceId === workspaceId)
          .map((s) => s.id),
      );
      sessionsStore.removeWhere((s) => s.workspaceId === workspaceId);
      if (removedIds.size > 0) {
        invalidatePanesSnapshots();
        setPanes((prev) => removeSessionsFromPanes(prev, removedIds));
      }
    },
    [invalidatePanesSnapshots, sessionsStore],
  );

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

  /**
   * Fold one stream item into the store. A session-targeted patch is a single
   * `Map` entry swap (no list clone); `usage`/`quota` patches additionally
   * skip list listeners inside the store (their ordering keys are unchanged).
   */
  const applyEvent = useCallback(
    (item: StreamItem): boolean => {
      if (item.stream === 'runtime' && item.event.type === 'session.deleted') {
        return sessionsStore.remove(item.event.sessionId);
      }

      if (item.stream === 'runtime' && item.event.type === 'session.created') {
        const createdId = item.event.sessionId;
        if (!sessionsStore.has(createdId)) fetchCreated(createdId);
        return false;
      }

      if (
        item.stream === 'plugin' &&
        item.pluginId === 'coordination' &&
        item.event.type === 'participant.registered'
      ) {
        const data = item.event.data as { sessionId?: string } | undefined;
        const createdId = data?.sessionId;
        if (typeof createdId === 'string' && !sessionsStore.has(createdId)) {
          fetchCreated(createdId);
        }
        return false;
      }

      const targetId = item.sessionId;
      if (!targetId) return false;
      const current = sessionsStore.get(targetId);
      if (current === undefined) return false;

      const patched = patchSessionFromEvent(current, item);
      if (patched === null) return false;
      return sessionsStore.patch(targetId, patched);
    },
    [fetchCreated, sessionsStore],
  );

  const fetchBoot = useCallback(async (): Promise<BootSnapshot> => {
    const systemBootstrap = client.systemBootstrap;
    try {
      const boot = systemBootstrap !== undefined ? await systemBootstrap() : await client.bootstrap();
      return { info: boot.info, all: boot.sessions, spaces: boot.workspaces, topPanes: boot.panes };
    } catch {
      const [info, all, spaces, topPanes] = await Promise.all([
        client.info(),
        client.sessions(),
        client.workspaces(),
        client.panes(),
      ]);
      return { info, all, spaces, topPanes };
    }
  }, [client]);

  const loadBoot = useCallback(
    (_key: string, token: StreamLoaderToken): Promise<BootSnapshot> => {
      const pending = fetchBoot();
      const markSettled = (): void => {
        if (token.isCurrent()) networkSettledRef.current = true;
      };
      void pending.then(markSettled, markSettled);
      return pending;
    },
    [fetchBoot],
  );

  const readSeed = useCallback(
    (): Promise<BootstrapResponse | undefined> => shellOfflineCache().get('boot', bootstrapDecoder),
    [],
  );

  const paintSeed = useCallback(
    (_key: string, seed: unknown, token: StreamLoaderToken): void => {
      if (!token.isCurrent() || networkSettledRef.current) return;
      let cachedBoot: BootstrapResponse;
      try {
        cachedBoot = bootstrapDecoder(seed);
      } catch {
        return;
      }
      // Local-first seed: paint the last boot snapshot immediately (zero
      // network on the paint path); the authoritative snapshot always wins.
      sessionsStore.setAll(cachedBoot.sessions);
      setAdapters(cachedBoot.info.adapters);
      adapterMetaRegistry.hydrate(
        cachedBoot.info.adapters.map((adapter) => ({ id: adapter.id, label: adapter.name })),
      );
      setServerCwd(cachedBoot.info.cwd);
      setWorkspaces(cachedBoot.workspaces);
      applyPanesSnapshot(0, cachedBoot.panes);
    },
    [applyPanesSnapshot, sessionsStore],
  );

  const beginLoad = useCallback((): void => {
    networkSettledRef.current = false;
    bootPanesSeqRef.current = ++panesFetchSeqRef.current;
  }, []);

  const applyBoot = useCallback(
    (_key: string, boot: BootSnapshot, buffered: readonly StreamItem[]): 'commit' | 'reload' => {
      // A lagged gap anywhere in the buffer invalidates the fetched snapshot:
      // drop it and reload instead of merging onto it.
      if (buffered.some(isRuntimeLagged)) return 'reload';
      // One notification round for the snapshot + buffered replay, however
      // many frames buffered while the fetch was in flight.
      sessionsStore.batch(() => {
        sessionsStore.setAll(boot.all);
        for (const item of buffered) {
          applyEvent(item);
        }
      });

      setAdapters(boot.info.adapters);
      // Paint labels immediately from the info frame, then refine with icons.
      adapterMetaRegistry.hydrate(
        boot.info.adapters.map((adapter) => ({ id: adapter.id, label: adapter.name })),
      );
      void refreshAdapters();
      setServerCwd(boot.info.cwd);
      setWorkspaces(boot.spaces);
      applyPanesSnapshot(bootPanesSeqRef.current, boot.topPanes);
      setBootSettled(true);
      // Write-through: the next cold load seeds from this snapshot instantly.
      void shellOfflineCache().set('boot', {
        info: boot.info,
        sessions: boot.all,
        workspaces: boot.spaces,
        panes: boot.topPanes,
      });
      return 'commit';
    },
    [applyEvent, applyPanesSnapshot, refreshAdapters, sessionsStore],
  );

  const handleLiveItem = useCallback(
    (item: StreamItem): void => {
      if (item.stream === 'runtime' && item.event.type === 'session.created') {
        const createdId = item.event.sessionId;
        if (!sessionsStore.has(createdId)) {
          forgetSessionTitle(createdId);
          fetchCreated(createdId);
        }
        return;
      }
      if (item.stream === 'runtime' && item.event.type === 'session.deleted') {
        forgetSessionTitle(item.event.sessionId);
      }
      applyEvent(item);
    },
    [applyEvent, fetchCreated, sessionsStore],
  );

  const subscribeStream = useCallback(
    (listener: (item: StreamItem) => void): (() => void) => {
      return events.subscribe((item: StreamItem) => {
        // Pane frames are live-only and global: apply them immediately, even while a
        // session reload is in flight, so an open `/pane/<id>` view follows every
        // mutation from other tabs, devices, or plugins.
        if (item.stream === 'pane') {
          if (item.event.type === 'pane.deleted') removePane(item.paneId);
          else upsertPane(item.event.pane);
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
        listener(item);
      });
    },
    [events, refreshAdapters, removePane, upsertPane],
  );

  const loader = useStreamLoader<BootSnapshot>({
    key: `boot:${streamKey}`,
    subscribe: subscribeStream,
    load: loadBoot,
    apply: applyBoot,
    seed: readSeed,
    onSeed: paintSeed,
    onItem: handleLiveItem,
    onBeforeLoad: beginLoad,
    onError: () => setBootSettled(true),
  });
  const { reload, error } = loader;

  // Pane frames are live-only and never replayed: anything published while
  // this tab's SSE was down — or had not yet connected (fast local-first
  // paints can render panes before the stream opens) — would strand an open
  // pane view on stale membership. Reconcile panes on every (re)connect;
  // sequence stamps keep the refresh from overwriting fresher live frames.
  useEffect(() => {
    let wasConnected = events.status().connected;
    return events.observeStatus(() => {
      const connected = events.status().connected;
      const reconnected = connected && !wasConnected;
      wasConnected = connected;
      if (!reconnected) return;
      const seq = ++panesFetchSeqRef.current;
      void client
        .panes()
        .then((fresh) => applyPanesSnapshot(seq, fresh))
        .catch(() => undefined);
    });
  }, [applyPanesSnapshot, client, events]);

  // Same derived shape as the old `useMemo` over the cloned array: live and
  // archived partitions, newest first (the arrays are the store's cached
  // snapshots, rebuilt lazily after a change and then ref-stable).
  const sessions = partitions.sessions as Session[];
  const archivedSessions = partitions.archivedSessions as Session[];

  return {
    sessions,
    archivedSessions,
    workspaces,
    panes,
    adapters,
    serverCwd,
    loading: loader.loading || !bootSettled,
    error,
    refresh: reload,
    upsertSession,
    removeSession,
    upsertWorkspace,
    removeWorkspace,
    upsertPane,
    removePane,
  };
}

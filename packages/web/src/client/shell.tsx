import type { Session, Workspace } from '@dirijen/web-sdk';
import {
  InspectorCapabilityToken,
  provideScopedCapability,
  registerCommand,
  type ShellLayout,
  updateHostStoreState,
} from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useShellLayout } from '@dirijen/web-sdk/client/hooks/use-shell-layout';
import { Overridable, ScopeProvider, Sheet, Slot, useToast } from '@dirijen/web-sdk/ui';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Group, Panel, Separator, useGroupRef } from 'react-resizable-panels';
import { SelectionMentionAction } from '@/files/selection-mention-action.tsx';
import { SessionSyncProvider, useApp } from './hooks/app-context.tsx';
import { useEventStatus } from './hooks/event-hub.ts';
import { useAttention } from './hooks/use-attention.ts';
import { usePaneManager } from './hooks/use-pane-manager.ts';
import { usePaneView } from './hooks/use-pane-view.ts';
import { useSessions } from './hooks/use-sessions.ts';
import {
  usePruneStalePanes,
  useShellAnnouncements,
  useShellShortcuts,
  useShellTitle,
} from './hooks/use-shell-effects.ts';
import { canShowSidebarAndWideInspector } from './lib/viewport.ts';
import { DetailPanel, type InspectorTab } from './panels/detail-panel.tsx';
import { useInspectorPanelRegistry } from './panels/registry.tsx';
import type { Route } from './router/route.ts';
import { forgetSessionTitle, sessionListTitle, sessionTitle } from './sidebar/session-title.ts';

const LazyShellDialogs = lazy(() =>
  import('./shell-dialogs.tsx').then((mod) => ({ default: mod.ShellDialogs })),
);

import { SessionsSidebar, type SidebarActions } from './sidebar/sessions-sidebar.tsx';
import { type AttentionSlot, AttentionSlotProvider } from './thread/attention-inline.tsx';
import { refusalOf } from './thread/controls/refusal.tsx';
import type { NewSessionDraft } from './thread/onboarding-state.tsx';
import { resolveGridSlots } from './thread/panes.ts';
import type { PaneThreadSnapshot } from './thread/session-pane.tsx';
import { type PaneActions, ThreadPane } from './thread/thread-pane.tsx';

/** Panel ids double as the persisted-split keys, so a saved layout survives. */
const PANEL_IDS = { sessions: 'sessions', main: 'main', detail: 'detail' } as const;

const DEFAULT_SIZES = { sessions: 20, detail: 26, wideDetail: 52 } as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function resolveGroupLayout(
  saved: ShellLayout | null,
  showSessions: boolean,
  showDetail: boolean,
  wideDetail = false,
): ShellLayout {
  const s = showSessions ? clamp(saved?.[PANEL_IDS.sessions] ?? DEFAULT_SIZES.sessions, 14, 34) : 0;
  const fallbackDetail = wideDetail ? DEFAULT_SIZES.wideDetail : DEFAULT_SIZES.detail;
  const d = showDetail ? clamp(saved?.[PANEL_IDS.detail] ?? fallbackDetail, 20, 72) : 0;
  const m = Math.max(20, 100 - s - d);
  const out: Record<string, number> = { [PANEL_IDS.main]: m };
  if (showSessions) out[PANEL_IDS.sessions] = s;
  if (showDetail) out[PANEL_IDS.detail] = d;
  return out;
}

interface ShellProps {
  /** Current location: `/session/<id>`, `/pane/<id>`, or home. */
  route: Route;
  onSelect: (sessionId: string | null) => void;
  onOpenPlugins?: (() => void) | undefined;
  onOpenGallery?: (() => void) | undefined;
  onLogout?: (() => void) | undefined;
}

/**
 * The three-region shell:
 *
 *   sessions sidebar (collapsible) · main thread (1–4 panes, 1 composer) · inspector (toggleable)
 *
 * On wide viewports, the sessions sidebar starts open and the inspector starts
 * collapsed so the reading column gets calm breathing room; both are toggleable
 * from the header and resizable with persisted widths. On compact viewports,
 * both side regions become overlay sheets.
 */
export function Shell({ route, onSelect, onOpenPlugins, onOpenGallery, onLogout }: ShellProps) {
  const { client, events } = useApp();
  const toast = useToast();
  const compact = useCompactViewport();
  const status = useEventStatus(events);
  const { layout, remember } = useShellLayout();

  const sessionsState = useSessions(client, events);

  const allSessions = useMemo(
    () => [...sessionsState.sessions, ...sessionsState.archivedSessions],
    [sessionsState.archivedSessions, sessionsState.sessions],
  );

  const attention = useAttention(client, events, sessionsState.adapters, allSessions);

  const sessionById = useMemo(() => {
    const map = new Map<string, Session>();
    for (const candidate of allSessions) map.set(candidate.id, candidate);
    return map;
  }, [allSessions]);

  const knownSessionIds = useMemo(() => new Set(sessionById.keys()), [sessionById]);

  const handleMissingPane = useCallback(
    (paneId: string) => {
      toast.push('That pane was deleted.', 'info');
      if (route.kind === 'pane' && route.paneId === paneId) onSelect(null);
    },
    [onSelect, route, toast],
  );

  // The URL is the source of truth for what is open; the pane list (kept live by
  // `pane.*` frames) is the source of truth for what a split contains.
  const paneView = usePaneView({
    route,
    panes: sessionsState.panes,
    sessionIds: knownSessionIds,
    loading: sessionsState.loading,
    onMissingPane: handleMissingPane,
  });
  const currentPaneState = paneView.layout;
  const commitPaneState = paneView.commit;
  const selectedId = currentPaneState.activeId ?? currentPaneState.paneIds[0] ?? null;

  const paneSessions = useMemo(
    () =>
      currentPaneState.paneIds
        .map((id) => sessionById.get(id))
        .filter((candidate): candidate is Session => candidate !== undefined),
    [currentPaneState.paneIds, sessionById],
  );

  const session: Session | undefined =
    selectedId === null ? undefined : (sessionById.get(selectedId) ?? paneSessions[0]);

  const [activeSnapshot, setActiveSnapshot] = useState<PaneThreadSnapshot | null>(null);
  const handleActiveSnapshotChange = useCallback((next: PaneThreadSnapshot | null) => {
    setActiveSnapshot(next);
  }, []);

  const gridSlots = useMemo(
    () =>
      resolveGridSlots(currentPaneState, new Set(sessionById.keys())).map((sid) =>
        sid !== null ? (sessionById.get(sid) ?? null) : null,
      ),
    [currentPaneState, sessionById],
  );

  const activeMessages =
    session !== undefined && activeSnapshot?.sessionId === session.id ? activeSnapshot.messages : [];

  const [sessionsOpen, setSessionsOpen] = useState(!compact);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<InspectorTab>('overview');
  const [detailMaximized, setDetailMaximized] = useState(false);
  const [newSessionDraft, setNewSessionDraft] = useState<NewSessionDraft>({ nonce: 0, tab: 'new' });
  const [workspaceDialog, setWorkspaceDialog] = useState<{
    open: boolean;
    workspace: Workspace | null;
  }>({ open: false, workspace: null });
  const [worktreeTarget, setWorktreeTarget] = useState<Workspace | null>(null);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);

  // Crossing wide -> compact closes both drawers so nothing stays trapped open.
  useEffect(() => {
    if (compact) {
      setSessionsOpen(false);
      setDetailOpen(false);
      setDetailMaximized(false);
    }
  }, [compact]);

  usePruneStalePanes({
    loading: sessionsState.loading,
    error: sessionsState.error,
    allSessions,
    currentPaneState,
    commitPaneState,
  });

  const workspace = sessionsState.workspaces.find((candidate) => candidate.id === session?.workspaceId);
  const title =
    session === undefined
      ? 'Dirijen'
      : activeSnapshot?.sessionId === session.id
        ? activeSnapshot.title
        : sessionTitle(session, []);
  const waitingCount =
    session === undefined
      ? 0
      : attention.pending.filter(
          (req) =>
            req.sessionId === session.id && (req.expiresAt === undefined || req.expiresAt > Date.now()),
        ).length;

  useEffect(() => {
    const activeSlotIdx = selectedId !== null ? currentPaneState.paneIds.indexOf(selectedId) : -1;
    updateHostStoreState({
      sessions: sessionsState.sessions,
      archivedSessions: sessionsState.archivedSessions,
      workspaces: sessionsState.workspaces,
      panes: sessionsState.panes,
      adapters: sessionsState.adapters,
      attention: attention.pending,
      loading: sessionsState.loading,
      serverCwd: sessionsState.serverCwd,
      connectionStatus: { connected: status.connected, error: status.error },
      route:
        route.kind === 'session'
          ? { kind: 'session', sessionId: route.sessionId }
          : route.kind === 'pane'
            ? { kind: 'pane', paneId: route.paneId }
            : route.kind === 'page'
              ? { kind: 'page', pageId: route.pageId }
              : { kind: route.kind },
      focus: {
        workspaceId: session?.workspaceId,
        paneId: currentPaneState.workspacePaneId ?? undefined,
        paneSlotIndex: activeSlotIdx >= 0 ? activeSlotIdx : undefined,
        sessionId: selectedId ?? undefined,
      },
    });
  }, [
    attention.pending,
    currentPaneState.paneIds,
    currentPaneState.workspacePaneId,
    route,
    selectedId,
    session?.workspaceId,
    sessionsState.adapters,
    sessionsState.archivedSessions,
    sessionsState.loading,
    sessionsState.panes,
    sessionsState.serverCwd,
    sessionsState.sessions,
    sessionsState.workspaces,
    status.connected,
    status.error,
  ]);

  useEffect(() => {
    const inspectorRef = provideScopedCapability(
      InspectorCapabilityToken,
      { surface: 'inspector', sessionId: session?.id, workspaceId: session?.workspaceId },
      {
        openPanel: (panelId) => {
          setDetailTab(panelId as InspectorTab);
          setDetailOpen(true);
        },
        close: () => {
          setDetailOpen(false);
          setDetailMaximized(false);
        },
        activePanel: () => (detailOpen ? detailTab : null),
        isOpen: () => detailOpen,
      },
    );
    const disposers = [
      inspectorRef,
      registerCommand(
        {
          id: 'inspector.openPanel',
          title: 'Open inspector panel',
          category: 'Inspector',
          handler: (ctx) => {
            if (typeof ctx.args === 'string' && ctx.args !== '') {
              setDetailTab(ctx.args as InspectorTab);
            }
            setDetailOpen(true);
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 40 },
      ),
      registerCommand(
        {
          id: 'inspector.close',
          title: 'Close inspector panel',
          category: 'Inspector',
          handler: () => {
            setDetailOpen(false);
            setDetailMaximized(false);
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 41 },
      ),
      ...(onOpenPlugins
        ? [
            registerCommand(
              {
                id: 'nav.openPlugins',
                title: 'Open plugins manager',
                category: 'Navigation',
                handler: () => onOpenPlugins(),
              },
              { pluginId: 'host', layer: 'builtin', order: 50 },
            ),
          ]
        : []),
      ...(onOpenGallery
        ? [
            registerCommand(
              {
                id: 'nav.openGallery',
                title: 'Open UI components gallery',
                category: 'Navigation',
                handler: () => onOpenGallery(),
              },
              { pluginId: 'host', layer: 'builtin', order: 51 },
            ),
          ]
        : []),
    ];
    return () => {
      for (const dispose of disposers.reverse()) dispose();
    };
  }, [detailOpen, detailTab, onOpenGallery, onOpenPlugins, session?.id, session?.workspaceId]);

  useShellTitle(session, title, waitingCount);
  const liveAnnouncement = useShellAnnouncements(session, title, waitingCount, status.connected);

  const openSearchFromShortcut = useCallback(() => {
    setSessionsOpen(true);
    requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('dirijen:focus-search'));
    });
  }, []);

  const toggleSidebarShortcut = useCallback(() => {
    setSessionsOpen((open) => !open);
  }, []);

  useShellShortcuts({
    currentPaneState,
    commitPaneState,
    onOpenSearch: openSearchFromShortcut,
    onToggleSidebar: toggleSidebarShortcut,
  });

  const recentFolders = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const candidate of [sessionsState.serverCwd, ...allSessions.map((s) => s.cwd)]) {
      if (!candidate || candidate.trim() === '' || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push(candidate);
    }
    return out;
  }, [allSessions, sessionsState.serverCwd]);

  const rememberLayout = useCallback(
    (next: Record<string, number>) => {
      remember({ ...(layout ?? {}), ...next });
    },
    [layout, remember],
  );

  const openNewSession = useCallback(
    (tab: 'new' | 'resume' = 'new', cwd?: string, workspaceId?: string) => {
      setNewSessionDraft((prev) => ({
        nonce: prev.nonce + 1,
        tab,
        cwd,
        workspaceId,
      }));
      onSelect(null);
      if (compact) setSessionsOpen(false);
    },
    [compact, onSelect],
  );

  const archiveSession = useCallback(
    (target: Session) => {
      const nextArchived = target.archived !== true;
      void client
        .archive(target.id, { archived: nextArchived })
        .then((updated) => {
          sessionsState.upsertSession(updated);
          toast.push(nextArchived ? 'Archived — history kept.' : 'Restored to the active list.', 'success');
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [client, sessionsState.upsertSession, toast],
  );

  const moveSessionToWorkspace = useCallback(
    (sessionId: string, targetWorkspaceId: string) => {
      const targetSession = allSessions.find((candidate) => candidate.id === sessionId);
      const targetWs = sessionsState.workspaces.find((candidate) => candidate.id === targetWorkspaceId);
      if (!targetSession || !targetWs || targetSession.workspaceId === targetWs.id) return;

      sessionsState.upsertSession({ ...targetSession, workspaceId: targetWs.id });
      void client
        .setWorkspace(targetSession.id, { workspaceId: targetWs.id })
        .then((updated) => {
          sessionsState.upsertSession(updated);
          toast.push(`Moved “${sessionListTitle(updated)}” to “${targetWs.name}”.`, 'success');
        })
        .catch((error: unknown) => {
          sessionsState.upsertSession(targetSession);
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [allSessions, client, sessionsState, toast],
  );

  const attentionSlot: AttentionSlot = {
    lookup: (requestId) => attention.byId(requestId),
    answer: (requestId, body) => attention.answer(requestId, body),
  };

  const sessionSync = useMemo(
    () => ({
      upsertSession: sessionsState.upsertSession,
      removeSession: sessionsState.removeSession,
      upsertWorkspace: sessionsState.upsertWorkspace,
    }),
    [sessionsState.removeSession, sessionsState.upsertSession, sessionsState.upsertWorkspace],
  );

  const onboarding = {
    adapters: sessionsState.adapters,
    sessions: sessionsState.sessions as Session[],
    workspaces: sessionsState.workspaces,
    serverCwd: sessionsState.serverCwd,
    recentFolders,
    refreshing: sessionsState.loading,
    onRefresh: sessionsState.refresh,
    draft: newSessionDraft,
    onSelectSession: onSelect,
    onWorkspaceCreated: (created: Workspace) => {
      sessionsState.upsertWorkspace(created);
    },
    onCreateWorktree: (target: Workspace) => setWorktreeTarget(target),
    onSessionCreated: (created: Session) => {
      forgetSessionTitle(created.id);
      sessionsState.upsertSession(created);
      void client
        .workspaces()
        .then((spaces) => {
          for (const space of spaces) sessionsState.upsertWorkspace(space);
        })
        .catch(() => {});
      onSelect(created.id);
      if (compact) setSessionsOpen(false);
    },
  };

  const panelRegistry = useInspectorPanelRegistry();
  const effectiveDetailTab: InspectorTab = panelRegistry.resolveActiveId(detailTab, session !== undefined);
  const activePanel: InspectorTab | null = detailOpen ? effectiveDetailTab : null;

  const toggleDetailTab = useCallback(
    (targetTab: InspectorTab): void => {
      if (detailOpen && effectiveDetailTab === targetTab) {
        setDetailOpen(false);
        setDetailMaximized(false);
        return;
      }
      // On medium screens (<1040px), close sidebar before opening wide split panels
      // so the main thread and inspector stay legible side-by-side.
      if (panelRegistry.isWide(targetTab) && !canShowSidebarAndWideInspector()) {
        setSessionsOpen(false);
      }
      setDetailTab(targetTab);
      setDetailOpen(true);
    },
    [detailOpen, effectiveDetailTab, panelRegistry],
  );

  const toggleSessions = useCallback((): void => {
    setSessionsOpen((open) => {
      const next = !open;
      if (
        next &&
        detailOpen &&
        panelRegistry.isWide(effectiveDetailTab) &&
        !canShowSidebarAndWideInspector()
      ) {
        setDetailOpen(false);
        setDetailMaximized(false);
      }
      return next;
    });
  }, [detailOpen, effectiveDetailTab, panelRegistry]);

  const paneManager = usePaneManager({
    client,
    panes: sessionsState.panes,
    paneSessions,
    sessionById,
    currentPaneState,
    commitPaneState,
    upsertPane: sessionsState.upsertPane,
    removePane: sessionsState.removePane,
  });

  const handleCreateNamedPaneForActiveSession = useCallback(() => {
    paneManager.openCreatePaneDialog();
  }, [paneManager.openCreatePaneDialog]);

  const paneActions = useMemo<PaneActions>(
    () => ({
      onEditPaneSetup:
        paneManager.matchingSavedPane !== undefined
          ? () => {
              if (paneManager.matchingSavedPane) {
                paneManager.openEditPaneDialog(paneManager.matchingSavedPane);
              }
            }
          : undefined,
      onCreateNamedPane: handleCreateNamedPaneForActiveSession,
      onAssignSlotSession: paneManager.handleAssignSlotSession,
      onClearSlot: paneManager.handleClearSlot,
      onChangeTemplate: paneManager.handleChangeTemplate,
      onChangeSizes: paneManager.handleChangeSizes,
      onResetSizes: paneManager.handleResetSizes,
      onToggleMaximizePane: paneManager.handleToggleMaximizePane,
      onToggleSessions: toggleSessions,
      onTogglePanel: toggleDetailTab,
      onDeleteSession: (target) => setDeleteTarget(target),
      onFocusPane: paneManager.handleFocusPane,
      onClosePane: paneManager.handleClosePane,
      onOpenInPane: paneManager.handleOpenInPane,
      onCollapsePanes: paneManager.handleCollapsePanes,
    }),
    [
      handleCreateNamedPaneForActiveSession,
      paneManager.handleAssignSlotSession,
      paneManager.handleClearSlot,
      paneManager.handleChangeTemplate,
      paneManager.handleChangeSizes,
      paneManager.handleResetSizes,
      paneManager.handleToggleMaximizePane,
      paneManager.handleFocusPane,
      paneManager.handleClosePane,
      paneManager.handleOpenInPane,
      paneManager.handleCollapsePanes,
      paneManager.matchingSavedPane,
      paneManager.openEditPaneDialog,
      toggleDetailTab,
      toggleSessions,
    ],
  );

  const sidebarActions = useMemo<SidebarActions>(
    () => ({
      onSelect: (id) => onSelect(id),
      onOpenInPane: paneManager.handleOpenInPane,
      onOpenPane: paneManager.handleOpenPane,
      onCreatePane: (initialSession) =>
        paneManager.openCreatePaneDialog(initialSession ? [initialSession.id] : undefined),
      onEditPane: paneManager.openEditPaneDialog,
      onDeletePane: paneManager.handleDeletePane,
      onAssignSessionToPane: paneManager.handleAssignSessionToPane,
      onRemoveSessionFromPane: paneManager.handleRemoveSessionFromPane,
      onRefresh: sessionsState.refresh,
      onCreate: () => openNewSession('new'),
      onCreateInWorkspace: (cwd, workspaceId) => openNewSession('new', cwd, workspaceId),
      onCreateWorkspace: () => setWorkspaceDialog({ open: true, workspace: null }),
      onEditWorkspace: (target) => setWorkspaceDialog({ open: true, workspace: target }),
      onCreateWorktree: (target) => setWorktreeTarget(target),
      onOpenPolicy: () => setPolicyOpen(true),
      onOpenPlugins,
      onOpenGallery,
      onLogout,
      onRenameSession: (target) => setRenameTarget(target),
      onArchiveSession: archiveSession,
      onDeleteSession: (target) => setDeleteTarget(target),
      onMoveSessionToWorkspace: moveSessionToWorkspace,
      onNavigated: compact ? () => setSessionsOpen(false) : undefined,
    }),
    [
      archiveSession,
      compact,
      moveSessionToWorkspace,
      onLogout,
      onOpenGallery,
      onOpenPlugins,
      onSelect,
      openNewSession,
      paneManager.handleAssignSessionToPane,
      paneManager.handleDeletePane,
      paneManager.handleOpenInPane,
      paneManager.handleOpenPane,
      paneManager.handleRemoveSessionFromPane,
      paneManager.openCreatePaneDialog,
      paneManager.openEditPaneDialog,
      sessionsState.refresh,
    ],
  );

  const mainPane = (
    <ScopeProvider
      value={{
        workspaceId: session?.workspaceId,
        paneId: currentPaneState.workspacePaneId ?? undefined,
        sessionId: selectedId ?? undefined,
        surface: 'thread',
      }}
    >
      <Overridable
        id="thread.pane"
        fallback={() => (
          <ThreadPane
            paneState={{
              paneSessions,
              gridSlots,
              activeSession: session,
              template: currentPaneState.template,
              sizes: currentPaneState.sizes,
              maximizedSessionId: currentPaneState.maximizedSessionId,
              savedPaneName: paneManager.matchingSavedPane?.name,
            }}
            shellState={{
              adapters: sessionsState.adapters,
              allSessions,
              attentionPending: attention.pending,
              status,
              compact,
              hasSessions: sessionsState.sessions.length > 0,
              sessionsOpen,
              activePanel,
            }}
            onboarding={onboarding}
            actions={paneActions}
            onActiveSnapshotChange={handleActiveSnapshotChange}
          />
        )}
      />
    </ScopeProvider>
  );

  const sidebar = (
    <Overridable
      id="shell.sidebar"
      fallback={() => (
        <SessionsSidebar
          sessions={sessionsState.sessions}
          archivedSessions={sessionsState.archivedSessions}
          workspaces={sessionsState.workspaces}
          panes={sessionsState.panes}
          pending={attention.pending}
          selectedId={selectedId}
          openPaneIds={paneManager.openPaneIdsSet}
          activePaneId={currentPaneState.workspacePaneId}
          loading={sessionsState.loading}
          error={sessionsState.error}
          actions={sidebarActions}
        />
      )}
    />
  );

  const detail = (
    <Overridable
      id="shell.inspector"
      fallback={() => (
        <DetailPanel
          session={session}
          workspace={workspace}
          messages={activeMessages}
          pending={attention.pending}
          open={detailOpen}
          tab={effectiveDetailTab}
          registry={panelRegistry}
          maximized={compact ? undefined : detailMaximized}
          onToggleMaximize={compact ? undefined : () => setDetailMaximized((prev) => !prev)}
          onClose={() => {
            setDetailOpen(false);
            setDetailMaximized(false);
          }}
          onOpenPolicy={() => setPolicyOpen(true)}
        />
      )}
    />
  );

  const dialogsEverOpenedRef = useRef(false);
  const anyDialogOpen =
    workspaceDialog.open ||
    paneManager.paneDialog.open ||
    worktreeTarget !== null ||
    renameTarget !== null ||
    deleteTarget !== null ||
    policyOpen;
  if (anyDialogOpen) dialogsEverOpenedRef.current = true;

  const groupRef = useGroupRef();
  const wideDetail = panelRegistry.isWide(effectiveDetailTab);
  const groupSig = `${sessionsOpen ? 's' : ''}-${detailOpen ? (wideDetail ? 'dw' : 'd') : ''}`;
  const prevGroupSigRef = useRef<string | null>(null);

  // Keep `<Group id="dirijen-shell">` stably mounted across panel/width toggles so
  // switching between normal and wide inspector tabs never remounts `mainPane` or
  // orphans a previous ResizeObserver tree inside `react-resizable-panels`.
  useEffect(() => {
    if (compact || (detailOpen && detailMaximized)) return;
    if (prevGroupSigRef.current === null) {
      prevGroupSigRef.current = groupSig;
      return;
    }
    if (prevGroupSigRef.current === groupSig) return;
    prevGroupSigRef.current = groupSig;
    try {
      groupRef.current?.setLayout(resolveGroupLayout(layout, sessionsOpen, detailOpen, wideDetail));
    } catch {
      // Panels settle on next commit if layout update races mount.
    }
  }, [compact, detailMaximized, detailOpen, groupRef, groupSig, layout, sessionsOpen, wideDetail]);

  return (
    <SessionSyncProvider sync={sessionSync}>
      <AttentionSlotProvider slot={attentionSlot}>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-toast) focus:rounded-md focus:border focus:border-border focus:bg-background focus:px-3 focus:py-1.5 focus:text-ui-sm focus:font-medium focus:text-foreground focus:shadow-elev-2 focus:outline-none"
        >
          Skip to main content
        </a>
        <output aria-live="polite" aria-atomic="true" className="sr-only">
          {liveAnnouncement}
        </output>
        <div
          data-slot="app-shell"
          className="fixed inset-x-0 top-(--app-viewport-top,0px) flex h-(--app-viewport-height,100dvh) w-full flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] text-foreground"
        >
          <Slot id="shell.banner" context={{ session, workspace, compact, onOpenPlugins }} />
          <Overridable
            id="shell.layout"
            props={{ compact, sessionsOpen, detailOpen }}
            fallback={() =>
              compact ? (
                <>
                  <div className="min-h-0 flex-1">{mainPane}</div>
                  <Sheet
                    open={sessionsOpen}
                    onOpenChange={setSessionsOpen}
                    side="left"
                    aria-label="Conversations"
                  >
                    <div className="h-full min-h-0">{sidebar}</div>
                  </Sheet>
                  <Sheet open={detailOpen} onOpenChange={setDetailOpen} side="right" aria-label="Inspector">
                    <div className="h-full min-h-0">{detail}</div>
                  </Sheet>
                </>
              ) : detailOpen && detailMaximized ? (
                <>
                  <div className="hidden">{mainPane}</div>
                  <div className="min-h-0 flex-1">{detail}</div>
                </>
              ) : (
                <Group
                  groupRef={groupRef}
                  id="dirijen-shell"
                  orientation="horizontal"
                  className="min-h-0 flex-1"
                  defaultLayout={resolveGroupLayout(layout, sessionsOpen, detailOpen, wideDetail)}
                  onLayoutChanged={(next, meta) => {
                    if (meta.isUserInteraction) rememberLayout(meta.requestedLayout ?? next);
                  }}
                >
                  {sessionsOpen ? (
                    <>
                      <Panel
                        id={PANEL_IDS.sessions}
                        defaultSize={`${DEFAULT_SIZES.sessions}`}
                        minSize="14"
                        maxSize="34"
                        className="min-w-0"
                      >
                        {sidebar}
                      </Panel>
                      <Separator className="w-px bg-border transition-colors hover:bg-ring/60 active:bg-ring" />
                    </>
                  ) : null}

                  <Panel id={PANEL_IDS.main} minSize="22" className="min-w-0">
                    {mainPane}
                  </Panel>

                  {detailOpen ? (
                    <>
                      <Separator className="w-px bg-border transition-colors hover:bg-ring/60 active:bg-ring" />
                      <Panel
                        id={PANEL_IDS.detail}
                        defaultSize={`${wideDetail ? DEFAULT_SIZES.wideDetail : DEFAULT_SIZES.detail}`}
                        minSize="20"
                        maxSize="72"
                        className="min-w-0"
                      >
                        {detail}
                      </Panel>
                    </>
                  ) : null}
                </Group>
              )
            }
          />
        </div>

        {dialogsEverOpenedRef.current ? (
          <Suspense fallback={null}>
            <LazyShellDialogs
              client={client}
              allSessions={allSessions}
              selectedId={selectedId}
              activeSessionId={session?.id}
              currentPaneState={currentPaneState}
              paneCount={sessionsState.panes.length}
              workspaceDialog={workspaceDialog}
              onWorkspaceDialogOpenChange={(open) => setWorkspaceDialog((prev) => ({ ...prev, open }))}
              paneDialog={paneManager.paneDialog}
              onPaneDialogOpenChange={(open) => paneManager.setPaneDialog((prev) => ({ ...prev, open }))}
              worktreeTarget={worktreeTarget}
              onClearWorktreeTarget={() => setWorktreeTarget(null)}
              renameTarget={renameTarget}
              onClearRenameTarget={() => setRenameTarget(null)}
              deleteTarget={deleteTarget}
              onClearDeleteTarget={() => setDeleteTarget(null)}
              policyOpen={policyOpen}
              onPolicyOpenChange={setPolicyOpen}
              onSelect={onSelect}
              onOpenPane={paneManager.handleOpenPane}
              onOpenNewSession={openNewSession}
              commitPaneState={commitPaneState}
              sessionsActions={sessionsState}
            />
          </Suspense>
        ) : null}
        <SelectionMentionAction />
      </AttentionSlotProvider>
    </SessionSyncProvider>
  );
}

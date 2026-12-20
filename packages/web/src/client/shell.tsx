import type { Session } from '@dirijen/web-sdk';
import { updateHostStoreState } from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useShellLayout as usePersistedShellLayout } from '@dirijen/web-sdk/client/hooks/use-shell-layout';
import { Overridable, ScopeProvider, Slot, useToast } from '@dirijen/web-sdk/ui';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { focusSearchSignal } from './lib/shell-signals.ts';
import { canShowSidebarAndWideInspector } from './lib/viewport.ts';
import { DetailPanel, type InspectorTab } from './panels/detail-panel.tsx';
import { useInspectorPanelRegistry } from './panels/registry.tsx';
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
import { LazyShellDialogs, type ShellProps } from './shell/shell-contracts.ts';
import { useShellCapabilities } from './shell/use-shell-capabilities.ts';
import { useShellCommands } from './shell/use-shell-commands.ts';
import { useShellDialogs } from './shell/use-shell-dialogs.ts';
import { useShellLayout } from './shell/use-shell-layout.ts';
import { useShellPaneActions, useShellSidebarActions } from './shell/use-shell-region-actions.ts';
import { useShellSessionActions } from './shell/use-shell-session-actions.ts';
import { sessionTitle } from './sidebar/session-title.ts';
import { SessionsSidebar } from './sidebar/sessions-sidebar.tsx';
import { WorkspaceShellTemplate } from './templates/index.ts';
import { type AttentionSlot, AttentionSlotProvider } from './thread/attention-inline.tsx';
import { resolveGridSlots } from './thread/panes.ts';
import type { PaneThreadSnapshot } from './thread/session-pane.tsx';
import { ThreadPane } from './thread/thread-pane.tsx';

const LazySelectionMentionAction = lazy(() =>
  import('@/files/selection-mention-action.tsx').then((mod) => ({ default: mod.SelectionMentionAction })),
);

export type { ShellProps } from './shell/shell-contracts.ts';

export function Shell({
  route,
  onSelect,
  onOpenPlugins,
  onOpenGallery,
  onLogout,
  initialSettingsTab,
  onCloseSettings,
}: ShellProps) {
  const { client, events } = useApp();
  const toast = useToast();
  const compact = useCompactViewport();
  const status = useEventStatus(events);
  const { layout, remember } = usePersistedShellLayout();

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

  const {
    sessionsOpen,
    setSessionsOpen,
    detailOpen,
    setDetailOpen,
    detailMaximized,
    setDetailMaximized,
    groupRef,
    defaultLayout,
    onLayoutChanged,
    onResetSessions,
    onKeyboardSessionsStep,
    onResetDetail,
    onKeyboardDetailStep,
  } = useShellLayout({ compact, layout, remember });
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

  const [detailTab, setDetailTab] = useState<InspectorTab>('overview');
  const {
    newSessionDraft,
    setNewSessionDraft,
    workspaceDialog,
    setWorkspaceDialog,
    worktreeTarget,
    setWorktreeTarget,
    settingsDialog,
    setSettingsDialog,
    renameTarget,
    setRenameTarget,
    deleteTarget,
    setDeleteTarget,
    dialogsEverOpenedRef,
  } = useShellDialogs({
    compact,
    initialSettingsTab,
    paneDialogOpen: paneManager.paneDialog.open,
    setSessionsOpen,
    setDetailOpen,
    setDetailMaximized,
  });

  const { openNewSession, archiveSession, moveSessionToWorkspace, onboarding } = useShellSessionActions({
    client,
    sessionsState,
    allSessions,
    compact,
    onSelect,
    setSessionsOpen,
    newSessionDraft,
    setNewSessionDraft,
    setWorktreeTarget,
    setSettingsDialog,
  });

  // Commands read live state through refs so clicking an inspector tab does not
  // unregister and re-register global commands and scoped capabilities.
  const inspectorStateRef = useRef({ open: detailOpen, tab: detailTab });
  inspectorStateRef.current = { open: detailOpen, tab: detailTab };
  const onOpenPluginsRef = useRef(onOpenPlugins);
  onOpenPluginsRef.current = onOpenPlugins;
  const onOpenGalleryRef = useRef(onOpenGallery);
  onOpenGalleryRef.current = onOpenGallery;
  const hasOpenPlugins = onOpenPlugins !== undefined;
  const hasOpenGallery = onOpenGallery !== undefined;

  // Open the inspector sheet/panel, dismissing the sessions drawer first on
  // compact so two native modal `<dialog>` layers never stack.
  const openDetailDrawer = useCallback(
    (tab: InspectorTab): void => {
      if (compact) {
        setSessionsOpen(false);
        setDetailMaximized(false);
      }
      setDetailTab(tab);
      setDetailOpen(true);
    },
    [compact, setDetailOpen, setSessionsOpen, setDetailMaximized],
  );

  // Crossing wide -> compact closes both drawers so nothing stays trapped open.
  // Keyed on the transition rather than `compact` itself, so opening a drawer
  // while already compact is never immediately undone.
  const prevCompactRef = useRef(compact);
  useEffect(() => {
    if (compact && !prevCompactRef.current) {
      setSessionsOpen(false);
      setDetailOpen(false);
      setDetailMaximized(false);
    }
    prevCompactRef.current = compact;
  }, [compact, setDetailOpen, setSessionsOpen, setDetailMaximized]);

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

  useShellCommands({
    session,
    inspectorStateRef,
    openDetailDrawer,
    setDetailOpen,
    setDetailMaximized,
    hasOpenPlugins,
    hasOpenGallery,
    openPluginsSettings: () => setSettingsDialog({ open: true, tab: 'plugins' }),
    onOpenGallery: () => onOpenGalleryRef.current?.(),
  });

  useShellTitle(session, title, waitingCount);
  const liveAnnouncement = useShellAnnouncements(session, title, waitingCount, status.connected);

  const openSessionsDrawer = useCallback((): void => {
    if (compact) {
      setDetailOpen(false);
    }
    setDetailMaximized(false);
    setSessionsOpen(true);
  }, [compact, setDetailOpen, setDetailMaximized, setSessionsOpen]);

  const openSearchFromShortcut = useCallback(() => {
    openSessionsDrawer();
    requestAnimationFrame(() => {
      focusSearchSignal.emit();
    });
  }, [openSessionsDrawer]);

  const prevPanelsOpenRef = useRef({ sessionsOpen, detailOpen });
  useEffect(() => {
    const prev = prevPanelsOpenRef.current;
    prevPanelsOpenRef.current = { sessionsOpen, detailOpen };
    const closedSidebar = prev.sessionsOpen && !sessionsOpen;
    const closedDetail = prev.detailOpen && !detailOpen;
    if (!closedSidebar && !closedDetail) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active !== null && active !== document.body && active.isConnected) return;
      const target =
        document.querySelector<HTMLElement>('[data-ui="composer-input"]') ??
        document.getElementById('main-content') ??
        document.querySelector<HTMLElement>('[data-ui="main-pane"]');
      target?.focus({ preventScroll: true });
    });
  }, [detailOpen, sessionsOpen]);

  const toggleSidebarShortcut = useCallback(() => {
    if (sessionsOpen) {
      setSessionsOpen(false);
      return;
    }
    openSessionsDrawer();
  }, [openSessionsDrawer, sessionsOpen, setSessionsOpen]);

  const openSettingsShortcut = useCallback(() => {
    setSettingsDialog({ open: true, tab: 'general' });
  }, [setSettingsDialog]);

  useShellShortcuts({
    currentPaneState,
    commitPaneState,
    onOpenSearch: openSearchFromShortcut,
    onToggleSidebar: toggleSidebarShortcut,
    onOpenSettings: openSettingsShortcut,
  });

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
      if (!compact && panelRegistry.isWide(targetTab) && !canShowSidebarAndWideInspector()) {
        setSessionsOpen(false);
      }
      openDetailDrawer(targetTab);
    },
    [
      compact,
      detailOpen,
      effectiveDetailTab,
      openDetailDrawer,
      panelRegistry,
      setSessionsOpen,
      setDetailOpen,
      setDetailMaximized,
    ],
  );

  const toggleSessions = useCallback((): void => {
    if (sessionsOpen) {
      setSessionsOpen(false);
      return;
    }
    if (detailOpen && panelRegistry.isWide(effectiveDetailTab) && !canShowSidebarAndWideInspector()) {
      setDetailOpen(false);
      setDetailMaximized(false);
    }
    openSessionsDrawer();
  }, [
    detailOpen,
    effectiveDetailTab,
    openSessionsDrawer,
    panelRegistry,
    sessionsOpen,
    setSessionsOpen,
    setDetailOpen,
    setDetailMaximized,
  ]);

  useShellCapabilities({
    client,
    toast,
    sessionById,
    commitPaneState,
    upsertPane: sessionsState.upsertPane,
    handleOpenInPane: paneManager.handleOpenInPane,
    onSelect,
    openDetailDrawer,
    inspectorStateRef,
    setSettingsDialog,
  });

  const paneActions = useShellPaneActions({
    paneManager,
    onSelect,
    onToggleSessions: toggleSessions,
    onTogglePanel: toggleDetailTab,
    onDeleteSession: setDeleteTarget,
  });

  const openGallery = useCallback((): void => {
    if (compact) {
      setSessionsOpen(false);
      setDetailOpen(false);
    }
    onOpenGallery?.();
  }, [compact, onOpenGallery, setSessionsOpen, setDetailOpen]);

  const sidebarActions = useShellSidebarActions({
    paneManager,
    compact,
    onSelect,
    onOpenGallery,
    onLogout,
    openGallery,
    openNewSession,
    archiveSession,
    moveSessionToWorkspace,
    onRefresh: sessionsState.refresh,
    setSessionsOpen,
    setWorkspaceDialog,
    setWorktreeTarget,
    setSettingsDialog,
    setRenameTarget,
    setDeleteTarget,
  });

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
          pending={attention.pending}
          open={detailOpen}
          tab={effectiveDetailTab}
          registry={panelRegistry}
          maximized={compact ? undefined : detailMaximized}
          onSelectTab={(nextTab) => {
            if (!compact && panelRegistry.isWide(nextTab) && !canShowSidebarAndWideInspector()) {
              setSessionsOpen(false);
            }
            openDetailDrawer(nextTab);
          }}
          onToggleMaximize={compact ? undefined : () => setDetailMaximized((prev) => !prev)}
          onClose={() => {
            setDetailOpen(false);
            setDetailMaximized(false);
          }}
          onOpenPolicy={() => setSettingsDialog({ open: true, tab: 'policy' })}
        />
      )}
    />
  );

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
        <Overridable
          id="shell.layout"
          props={{ compact, sessionsOpen, detailOpen }}
          fallback={() => (
            <WorkspaceShellTemplate
              compact={compact}
              sessionsOpen={sessionsOpen}
              detailOpen={detailOpen}
              detailMaximized={detailMaximized}
              onSessionsOpenChange={setSessionsOpen}
              onDetailOpenChange={setDetailOpen}
              sidebar={sidebar}
              main={mainPane}
              inspector={detail}
              banner={<Slot id="shell.banner" context={{ session, workspace, compact, onOpenPlugins }} />}
              overlay={
                <>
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
                        onWorkspaceDialogOpenChange={(open) =>
                          setWorkspaceDialog((prev) => ({ ...prev, open }))
                        }
                        paneDialog={paneManager.paneDialog}
                        onPaneDialogOpenChange={(open) =>
                          paneManager.setPaneDialog((prev) => ({ ...prev, open }))
                        }
                        worktreeTarget={worktreeTarget}
                        onClearWorktreeTarget={() => setWorktreeTarget(null)}
                        renameTarget={renameTarget}
                        onClearRenameTarget={() => setRenameTarget(null)}
                        deleteTarget={deleteTarget}
                        onClearDeleteTarget={() => setDeleteTarget(null)}
                        settingsDialog={settingsDialog}
                        onSettingsOpenChange={(open) => {
                          setSettingsDialog((prev) => ({ ...prev, open }));
                          if (!open && initialSettingsTab !== undefined) onCloseSettings?.();
                        }}
                        onSettingsSectionChange={(tab) => setSettingsDialog((prev) => ({ ...prev, tab }))}
                        onLogout={onLogout}
                        onOpenGallery={onOpenGallery === undefined ? undefined : openGallery}
                        onSelect={onSelect}
                        onOpenPane={paneManager.handleOpenPane}
                        onOpenNewSession={openNewSession}
                        commitPaneState={commitPaneState}
                        sessionsActions={sessionsState}
                      />
                    </Suspense>
                  ) : null}
                  <Suspense fallback={null}>
                    <LazySelectionMentionAction />
                  </Suspense>
                </>
              }
              layout={layout}
              defaultLayout={defaultLayout}
              groupRef={groupRef}
              onLayoutChanged={onLayoutChanged}
              onResetSessions={onResetSessions}
              onKeyboardSessionsStep={onKeyboardSessionsStep}
              onResetDetail={onResetDetail}
              onKeyboardDetailStep={onKeyboardDetailStep}
            />
          )}
        />
      </AttentionSlotProvider>
    </SessionSyncProvider>
  );
}

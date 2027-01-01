import { APP_NAME, type Session } from '@dirijen/web-sdk';
import {
  useCompactViewport,
  useInspectorOverlaySide,
  useShellMode,
} from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useShellLayout as usePersistedShellLayout } from '@dirijen/web-sdk/client/hooks/use-shell-layout';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { SHELL_MODE_SPECS } from '@dirijen/web-sdk/client/runtime/responsive';
import { ScopeProvider, Slot, useToast } from '@dirijen/web-sdk/ui';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AttentionInboxProvider } from './attention/inbox/inbox-context.tsx';
import { useAttentionInbox } from './attention/inbox/use-attention-inbox.ts';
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
import { preloadInBackground } from './lib/deferred.tsx';
import { ChatBody } from './lib/deferred-chat.tsx';
import { SETTINGS_SECTION_IDS } from './lib/settings-sections.ts';
import { focusSearchSignal } from './lib/shell-signals.ts';
import type { InspectorTab } from './panels/detail-panel.tsx';
import { useInspectorPanelRegistry } from './panels/registry.tsx';
/**
 * The three-region shell:
 *
 *   sessions sidebar (collapsible) · main thread (1–4 panes, 1 composer) · inspector (toggleable)
 *
 * On wide viewports, the sessions sidebar starts open and the inspector starts
 * collapsed so the reading column gets calm breathing room; both are toggleable
 * from the header and resizable with persisted widths. Narrower shell modes turn
 * the inspector, then the sidebar, into overlay sheets (`SHELL_MODE_SPECS`).
 */
import { BootLoadingScreen, shouldHoldBootScreen } from './router/boot-screen.tsx';
import { openSettings } from './settings/settings-navigation.ts';
import { LazyShellDialogs, type ShellProps } from './shell/shell-contracts.ts';
import {
  InspectorSurface,
  ShellLayoutSurface,
  SidebarSurface,
  ThreadPaneSurface,
} from './shell/shell-surfaces.tsx';
import { usePhoneSessionStart } from './shell/use-phone-session-start.ts';
import { useShellCapabilities } from './shell/use-shell-capabilities.ts';
import { useShellChrome } from './shell/use-shell-chrome.ts';
import { useShellCommands } from './shell/use-shell-commands.ts';
import { useShellPaneActions, useShellSidebarActions } from './shell/use-shell-region-actions.ts';
import { useShellSessionActions } from './shell/use-shell-session-actions.ts';
import { sessionTitle } from './sidebar/session-title.ts';
import { type AttentionSlot, AttentionSlotProvider } from './thread/attention-inline.tsx';
import { resolveGridSlots } from './thread/panes.ts';
import type { PaneThreadSnapshot } from './thread/session-pane.tsx';

const LazySelectionMentionAction = lazy(() =>
  import('@/files/selection-mention-action.tsx').then((mod) => ({ default: mod.SelectionMentionAction })),
);

// Separate chunk: the palette is closed at boot, so its code stays out of the eager bundle.
const LazyCommandPalette = lazy(() =>
  import('./command-palette/command-palette-host.tsx').then((mod) => ({ default: mod.CommandPaletteHost })),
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
  const runtime = useClientRuntime();
  const { client, events } = useApp();
  const toast = useToast();
  // `compact` shapes content; the shell mode decides which side panels overlay.
  const compact = useCompactViewport();
  const modeSpec = SHELL_MODE_SPECS[useShellMode()];
  const sidebarOverlay = modeSpec.sidebar === 'overlay';
  const inspectorOverlay = modeSpec.inspector === 'overlay';
  const inspectorSide = useInspectorOverlaySide();
  const status = useEventStatus(events);
  const { layout, remember } = usePersistedShellLayout();

  const sessionsState = useSessions(client, events);
  // Latch once the very first workspace load settles so later SSE reconnects or
  // manual refreshes never yank live views back to the full-screen boot loader.
  const [initialBootDone, setInitialBootDone] = useState(() => !sessionsState.loading);
  useEffect(() => {
    if (!sessionsState.loading && !initialBootDone) {
      setInitialBootDone(true);
    }
  }, [initialBootDone, sessionsState.loading]);
  // The list is what gets clicked next: fetch the conversation view right after it.
  useEffect(() => {
    if (!sessionsState.loading) preloadInBackground(ChatBody.preload);
  }, [sessionsState.loading]);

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

  const inbox = useAttentionInbox({
    pending: attention.pending,
    loaded: attention.loaded,
    sessions: sessionById,
    workspaces: sessionsState.workspaces,
    selectedId,
    paneSessionIds: currentPaneState.paneIds,
    onFocusPane: paneManager.handleFocusPane,
    onSelect,
  });

  const chrome = useShellChrome({
    sidebarOverlay,
    inspectorOverlay,
    layout,
    remember,
    initialSettingsTab,
    paneDialogOpen: paneManager.paneDialog.open,
  });
  const {
    sessionsOpen,
    setSessionsOpen,
    detailOpen,
    setDetailOpen,
    detailMaximized,
    setDetailMaximized,
    detailTab,
    inspectorStateRef,
    groupRef,
    defaultLayout,
    onLayoutChanged,
    onResetSessions,
    onKeyboardSessionsStep,
    onResetDetail,
    onKeyboardDetailStep,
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
    dialogsEverOpened,
    openSettingsSection,
    dismissDrawers,
    openDetailDrawer,
    closeDetailDrawer,
    openSessionsDrawer,
  } = chrome;

  const { openNewSession, archiveSession, moveSessionToWorkspace, onboarding } = useShellSessionActions({
    client,
    sessionsState,
    allSessions,
    compact: sidebarOverlay,
    onSelect,
    setSessionsOpen,
    newSessionDraft,
    setNewSessionDraft,
    setWorktreeTarget,
  });

  const onOpenGalleryRef = useRef(onOpenGallery);
  useEffect(() => {
    onOpenGalleryRef.current = onOpenGallery;
  }, [onOpenGallery]);
  const hasOpenPlugins = onOpenPlugins !== undefined;
  const hasOpenGallery = onOpenGallery !== undefined;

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
      ? APP_NAME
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
    runtime.hostStore.update({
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
    runtime,
  ]);

  const openPluginsSettings = useCallback((): void => {
    openSettings(SETTINGS_SECTION_IDS.plugins);
  }, []);
  const openGalleryCommand = useCallback((): void => {
    onOpenGalleryRef.current?.();
  }, []);

  const newChatCommand = useCallback(() => {
    openNewSession('new');
    if (sidebarOverlay) setPaletteOpen(false);
  }, [openNewSession, sidebarOverlay]);

  useShellCommands({
    onNewChat: newChatCommand,
    session,
    inspectorStateRef,
    openDetailDrawer,
    setDetailOpen,
    setDetailMaximized,
    hasOpenPlugins,
    hasOpenGallery,
    openPluginsSettings,
    onOpenGallery: hasOpenGallery ? openGalleryCommand : undefined,
  });

  usePhoneSessionStart({
    loading: sessionsState.loading,
    atHome: route.kind === 'home',
    hasSessions: sessionsState.sessions.length > 0,
    openSessions: openSessionsDrawer,
  });
  useShellTitle(session, title, waitingCount);
  const liveAnnouncement = useShellAnnouncements(session, title, waitingCount, status.connected);

  const openSearchFromShortcut = useCallback(() => {
    openSessionsDrawer();
    requestAnimationFrame(() => {
      focusSearchSignal.emit();
    });
  }, [openSessionsDrawer]);

  const toggleSidebarShortcut = useCallback(() => {
    if (sessionsOpen) {
      setSessionsOpen(false);
      return;
    }
    openSessionsDrawer();
  }, [openSessionsDrawer, sessionsOpen, setSessionsOpen]);

  const openSettingsShortcut = useCallback(() => {
    openSettings();
  }, []);

  const [paletteOpen, setPaletteOpen] = useState(false);

  const openPalette = useCallback(() => {
    setPaletteOpen(true);
  }, []);

  const openPaletteShortcut = useCallback(() => {
    setPaletteOpen((prev) => !prev);
  }, []);

  useShellShortcuts({
    currentPaneState,
    commitPaneState,
    onOpenSearch: openSearchFromShortcut,
    onOpenPalette: openPaletteShortcut,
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
        closeDetailDrawer();
        return;
      }
      openDetailDrawer(targetTab);
    },
    [closeDetailDrawer, detailOpen, effectiveDetailTab, openDetailDrawer],
  );

  const toggleSessions = useCallback((): void => {
    if (sessionsOpen) {
      setSessionsOpen(false);
      return;
    }
    openSessionsDrawer();
  }, [openSessionsDrawer, sessionsOpen, setSessionsOpen]);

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
    openSettingsSection,
  });

  const paneActions = useShellPaneActions({
    paneManager,
    onSelect,
    onToggleSessions: toggleSessions,
    onTogglePanel: toggleDetailTab,
    onDeleteSession: setDeleteTarget,
  });

  const openGallery = useCallback((): void => {
    dismissDrawers();
    onOpenGallery?.();
  }, [dismissDrawers, onOpenGallery]);

  const sidebarActions = useShellSidebarActions({
    paneManager,
    compact: sidebarOverlay,
    onSelect,
    onOpenGallery,
    onOpenPalette: openPalette,
    onLogout,
    openGallery,
    openNewSession,
    archiveSession,
    moveSessionToWorkspace,
    onRefresh: sessionsState.refresh,
    setSessionsOpen,
    setWorkspaceDialog,
    setWorktreeTarget,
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
      <ThreadPaneSurface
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
    </ScopeProvider>
  );

  const sidebar = (
    <SidebarSurface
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
  );

  const detail = (
    <InspectorSurface
      session={session}
      workspace={workspace}
      pending={attention.pending}
      open={detailOpen}
      tab={effectiveDetailTab}
      registry={panelRegistry}
      overlay={inspectorOverlay}
      maximized={inspectorOverlay ? undefined : detailMaximized}
      onSelectTab={openDetailDrawer}
      onToggleMaximize={inspectorOverlay ? undefined : () => setDetailMaximized((prev) => !prev)}
      onClose={closeDetailDrawer}
      onOpenPolicy={() => openSettings(SETTINGS_SECTION_IDS.policy)}
    />
  );

  if (
    shouldHoldBootScreen({
      authPhase: 'ready',
      hasEvents: true,
      pluginsSettled: true,
      sessionsLoading: sessionsState.loading,
      initialBootDone,
    })
  ) {
    return <BootLoadingScreen />;
  }

  return (
    <SessionSyncProvider sync={sessionSync}>
      <AttentionSlotProvider slot={attentionSlot}>
        <AttentionInboxProvider inbox={inbox}>
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-toast) focus:rounded-md focus:border focus:border-border focus:bg-background focus:px-3 focus:py-1.5 focus:text-ui-sm focus:font-medium focus:text-foreground focus:shadow-elev-2 focus:outline-none"
          >
            Skip to main content
          </a>
          <output aria-live="polite" aria-atomic="true" className="sr-only">
            {liveAnnouncement}
          </output>
          <ShellLayoutSurface
            compact={sidebarOverlay}
            sidebarOverlay={sidebarOverlay}
            inspectorOverlay={inspectorOverlay}
            inspectorSide={inspectorSide}
            sessionsOpen={sessionsOpen}
            detailOpen={detailOpen}
            detailMaximized={detailMaximized}
            onSessionsOpenChange={setSessionsOpen}
            onDetailOpenChange={setDetailOpen}
            sidebar={sidebar}
            main={mainPane}
            inspector={detail}
            inspectorPanelId={effectiveDetailTab}
            banner={<Slot id="shell.banner" context={{ session, workspace, compact, onOpenPlugins }} />}
            overlay={
              <>
                {dialogsEverOpened ? (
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
                <Suspense fallback={null}>
                  <LazyCommandPalette
                    open={paletteOpen}
                    onOpenChange={setPaletteOpen}
                    commands={runtime.commands}
                    sessions={sessionsState.sessions}
                    onSelectSession={onSelect}
                  />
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
        </AttentionInboxProvider>
      </AttentionSlotProvider>
    </SessionSyncProvider>
  );
}

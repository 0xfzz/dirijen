import { MAX_WORKSPACE_PANE_SESSIONS, type Session, type Workspace } from '@dirijen/web-sdk';
import {
  InspectorCapabilityToken,
  provideScopedCapability,
  registerCommand,
  resolveScopedCapability,
  ShellActionCapabilityToken,
  TextBufferCapabilityToken,
  updateHostStoreState,
} from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useShellLayout as usePersistedShellLayout } from '@dirijen/web-sdk/client/hooks/use-shell-layout';
import { Overridable, ScopeProvider, Slot, useToast } from '@dirijen/web-sdk/ui';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SelectionMentionAction } from '@/files/selection-mention-action.tsx';
import { toggleCrewStripVisible } from './coordination/lifecycle/preferences.ts';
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
import { requestComposerMention } from './lib/composer-mention.ts';
import { canShowSidebarAndWideInspector } from './lib/viewport.ts';
import { DetailPanel, type InspectorTab } from './panels/detail-panel.tsx';
import { useInspectorPanelRegistry } from './panels/registry.tsx';
import type { Route } from './router/route.ts';
import type { SettingsSectionId } from './settings/settings-dialog.tsx';
import { useShellLayout } from './shell/use-shell-layout.ts';
import { forgetSessionTitle, sessionListTitle, sessionTitle } from './sidebar/session-title.ts';
import { WorkspaceShellTemplate } from './templates/index.ts';

const LazyShellDialogs = lazy(() =>
  import('./shell-dialogs.tsx').then((mod) => ({ default: mod.ShellDialogs })),
);

import { focusSearchSignal } from './lib/shell-signals.ts';
import { SessionsSidebar, type SidebarActions } from './sidebar/sessions-sidebar.tsx';
import { type AttentionSlot, AttentionSlotProvider } from './thread/attention-inline.tsx';
import { toggleSessionArchive } from './thread/controls/archive.ts';
import { refusalOf } from './thread/controls/refusal.tsx';
import type { NewSessionDraft } from './thread/onboarding-state.tsx';
import {
  defaultTemplateForCount,
  openWorkspacePaneState,
  paneNameFromSessions,
  resolveGridSlots,
} from './thread/panes.ts';
import type { PaneThreadSnapshot } from './thread/session-pane.tsx';
import { type PaneActions, ThreadPane } from './thread/thread-pane.tsx';

interface ShellProps {
  /** Current location: `/session/<id>`, `/pane/<id>`, or home. */
  route: Route;
  onSelect: (sessionId: string | null) => void;
  onOpenPlugins?: (() => void) | undefined;
  onOpenGallery?: (() => void) | undefined;
  onLogout?: (() => void) | undefined;
  /** Opens Settings on the requested section, used by `/plugins` deep links. */
  initialSettingsTab?: SettingsSectionId | undefined;
  onCloseSettings?: (() => void) | undefined;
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
  const [detailTab, setDetailTab] = useState<InspectorTab>('overview');
  const [newSessionDraft, setNewSessionDraft] = useState<NewSessionDraft>({ nonce: 0, tab: 'new' });
  const [workspaceDialog, setWorkspaceDialog] = useState<{
    open: boolean;
    workspace: Workspace | null;
  }>({ open: false, workspace: null });
  const [worktreeTarget, setWorktreeTarget] = useState<Workspace | null>(null);
  const [settingsDialog, setSettingsDialog] = useState<{ open: boolean; tab: SettingsSectionId }>({
    open: initialSettingsTab !== undefined,
    tab: initialSettingsTab ?? 'general',
  });

  useEffect(() => {
    setSettingsDialog((prev) => {
      if (initialSettingsTab === undefined) {
        return prev.open ? { ...prev, open: false } : prev;
      }
      return prev.open && prev.tab === initialSettingsTab ? prev : { open: true, tab: initialSettingsTab };
    });
  }, [initialSettingsTab]);
  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);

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

  useEffect(() => {
    const inspectorRef = provideScopedCapability(
      InspectorCapabilityToken,
      { surface: 'inspector', sessionId: session?.id, workspaceId: session?.workspaceId },
      {
        openPanel: (panelId) => {
          inspectorStateRef.current = { open: true, tab: panelId as InspectorTab };
          openDetailDrawer(panelId as InspectorTab);
        },
        close: () => {
          inspectorStateRef.current = { ...inspectorStateRef.current, open: false };
          setDetailOpen(false);
          setDetailMaximized(false);
        },
        activePanel: () => (inspectorStateRef.current.open ? inspectorStateRef.current.tab : null),
        isOpen: () => inspectorStateRef.current.open,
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
            const tab =
              typeof ctx.args === 'string' && ctx.args !== ''
                ? (ctx.args as InspectorTab)
                : inspectorStateRef.current.tab;
            inspectorStateRef.current = { open: true, tab };
            openDetailDrawer(tab);
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 40 },
      ),
      registerCommand(
        {
          id: 'crew.toggleStrip',
          title: 'Toggle agent strip',
          category: 'Agents',
          handler: () => {
            toggleCrewStripVisible();
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 42 },
      ),
      registerCommand(
        {
          id: 'inspector.close',
          title: 'Close inspector panel',
          category: 'Inspector',
          handler: () => {
            inspectorStateRef.current = { ...inspectorStateRef.current, open: false };
            setDetailOpen(false);
            setDetailMaximized(false);
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 41 },
      ),
      ...(hasOpenPlugins
        ? [
            registerCommand(
              {
                id: 'nav.openPlugins',
                title: 'Open plugins manager',
                category: 'Navigation',
                handler: () => setSettingsDialog({ open: true, tab: 'plugins' }),
              },
              { pluginId: 'host', layer: 'builtin', order: 50 },
            ),
          ]
        : []),
      ...(hasOpenGallery
        ? [
            registerCommand(
              {
                id: 'nav.openGallery',
                title: 'Open UI components gallery',
                category: 'Navigation',
                handler: () => onOpenGalleryRef.current?.(),
              },
              { pluginId: 'host', layer: 'builtin', order: 51 },
            ),
          ]
        : []),
    ];
    return () => {
      for (const dispose of disposers.reverse()) dispose();
    };
  }, [
    hasOpenGallery,
    hasOpenPlugins,
    openDetailDrawer,
    session?.id,
    session?.workspaceId,
    setDetailOpen,
    setDetailMaximized,
  ]);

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
  }, []);

  useShellShortcuts({
    currentPaneState,
    commitPaneState,
    onOpenSearch: openSearchFromShortcut,
    onToggleSidebar: toggleSidebarShortcut,
    onOpenSettings: openSettingsShortcut,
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
    [compact, onSelect, setSessionsOpen],
  );

  const archiveSession = useCallback(
    (target: Session) => {
      void toggleSessionArchive(client, target)
        .then((toggled) => {
          sessionsState.upsertSession(toggled.session);
          toast.push(toggled.note, 'success');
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
    onManageHarnesses: () => {
      if (compact) setSessionsOpen(false);
      setSettingsDialog({ open: true, tab: 'harnesses' });
    },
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

  useEffect(() => {
    const openSessionsInSplit = (sessionIds: readonly string[]): void => {
      const valid = sessionIds.filter((id) => sessionById.has(id));
      if (valid.length === 0) return;
      if (valid.length === 1) {
        paneManager.handleOpenInPane(valid[0] as string);
        return;
      }
      if (valid.length > MAX_WORKSPACE_PANE_SESSIONS) {
        toast.push(`Opening the first ${MAX_WORKSPACE_PANE_SESSIONS} sessions in split panes.`, 'info');
      }
      const limited = valid.slice(0, MAX_WORKSPACE_PANE_SESSIONS);
      const members = limited
        .map((id) => sessionById.get(id))
        .filter((entry): entry is Session => entry !== undefined);
      void client
        .createPane({
          name: paneNameFromSessions(members),
          sessionIds: limited,
          settings: {
            template: defaultTemplateForCount(limited.length),
            slots: limited,
          },
        })
        .then((created) => {
          sessionsState.upsertPane(created);
          commitPaneState(openWorkspacePaneState(created, new Set(sessionById.keys()), limited[0]));
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    };
    return provideScopedCapability(
      ShellActionCapabilityToken,
      {},
      {
        openInspectorPanel: (panelId) => {
          inspectorStateRef.current = { open: true, tab: panelId as InspectorTab };
          openDetailDrawer(panelId as InspectorTab);
        },
        openSessions: (sessionIds) => {
          const first = sessionIds[0];
          if (first !== undefined) onSelect(first);
        },
        openSessionsInSplit,
        openSettingsSection: (section) => {
          setSettingsDialog({ open: true, tab: section as SettingsSectionId });
        },
        focusComposer: () => {
          resolveScopedCapability(TextBufferCapabilityToken)?.focus();
        },
        insertComposerMention: (kind, payload) => {
          requestComposerMention(kind, payload);
        },
      },
    );
  }, [
    client,
    commitPaneState,
    onSelect,
    openDetailDrawer,
    paneManager.handleOpenInPane,
    sessionById,
    sessionsState.upsertPane,
    toast,
  ]);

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
      onSelectSession: (id) => onSelect(id),
      onTogglePanel: toggleDetailTab,
      onDeleteSession: (target) => setDeleteTarget(target),
      onFocusPane: paneManager.handleFocusPane,
      onClosePane: paneManager.handleClosePane,
      onOpenInPane: paneManager.handleOpenInPane,
      onCollapsePanes: paneManager.handleCollapsePanes,
    }),
    [
      handleCreateNamedPaneForActiveSession,
      onSelect,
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

  const openGallery = useCallback((): void => {
    if (compact) {
      setSessionsOpen(false);
      setDetailOpen(false);
    }
    onOpenGallery?.();
  }, [compact, onOpenGallery, setSessionsOpen, setDetailOpen]);

  const sidebarActions = useMemo<SidebarActions>(
    () => ({
      onSelect: (id) => onSelect(id),
      onOpenInPane: paneManager.handleOpenInPane,
      onOpenPane: paneManager.handleOpenPane,
      onCreatePane: (initialSession, initialTemplate) =>
        paneManager.openCreatePaneDialog(initialSession ? [initialSession.id] : undefined, initialTemplate),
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
      onOpenSettings: (section) => {
        if (compact) setSessionsOpen(false);
        setSettingsDialog({ open: true, tab: (section ?? 'general') as SettingsSectionId });
      },
      onOpenPolicy: () => {
        if (compact) setSessionsOpen(false);
        setSettingsDialog({ open: true, tab: 'policy' });
      },
      onOpenPlugins: () => {
        if (compact) setSessionsOpen(false);
        setSettingsDialog({ open: true, tab: 'plugins' });
      },
      onOpenGallery: onOpenGallery === undefined ? undefined : openGallery,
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
      onOpenGallery,
      onLogout,
      onSelect,
      openGallery,
      openNewSession,
      paneManager.handleAssignSessionToPane,
      paneManager.handleDeletePane,
      paneManager.handleOpenInPane,
      paneManager.handleOpenPane,
      paneManager.handleRemoveSessionFromPane,
      paneManager.openCreatePaneDialog,
      paneManager.openEditPaneDialog,
      sessionsState.refresh,
      setSessionsOpen,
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

  const dialogsEverOpenedRef = useRef(false);
  const anyDialogOpen =
    workspaceDialog.open ||
    paneManager.paneDialog.open ||
    worktreeTarget !== null ||
    renameTarget !== null ||
    deleteTarget !== null ||
    settingsDialog.open;
  if (anyDialogOpen) dialogsEverOpenedRef.current = true;

  // Compact: drawers are modal sheets, so opening any dialog must dismiss both
  // first — otherwise two top-layer overlays trap each other's pointer events.
  useEffect(() => {
    if (!compact || !anyDialogOpen) return;
    setSessionsOpen(false);
    setDetailOpen(false);
    setDetailMaximized(false);
  }, [anyDialogOpen, compact, setDetailMaximized, setDetailOpen, setSessionsOpen]);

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
                  <SelectionMentionAction />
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

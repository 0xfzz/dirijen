import type { AttentionRequest, Pane, Session, Workspace } from '@dirijen/web-sdk';
import { sidebarViewExtensionPoint } from '@dirijen/web-sdk/client';
import { useClientRuntime, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { focusSearchSignal } from '../lib/shell-signals.ts';
import type { DraggedSessionPayload } from './session-drag.ts';
import type { SidebarActions } from './sidebar-context.tsx';
import { groupSessionsByWorkspace, groupTopLevelPanes } from './workspace-grouping.ts';
import { assignWorkspaceTones } from './workspace-tone.ts';

export interface SessionsSidebarProps {
  readonly sessions: readonly Session[];
  readonly archivedSessions?: readonly Session[];
  readonly workspaces: readonly Workspace[];
  readonly panes?: readonly Pane[];
  readonly pending: readonly AttentionRequest[];
  readonly selectedId: string | null;
  readonly openPaneIds?: ReadonlySet<string> | undefined;
  readonly activePaneId?: string | null | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly actions: SidebarActions;
}

/**
 * Sidebar filtering, drag staging, and action context. Pure state/derivation;
 * all chrome rendering lives in `SessionsSidebar` and its child organisms.
 */
export function useSessionsSidebarModel({
  sessions,
  archivedSessions = [],
  workspaces,
  panes = [],
  pending,
  selectedId,
  openPaneIds,
  activePaneId,
  loading,
  error,
  actions,
}: SessionsSidebarProps) {
  const runtime = useClientRuntime();
  const { onMoveSessionToWorkspace } = actions;
  const [filter, setFilter] = useState('');
  const [view, setView] = useState<'active' | 'archived'>('active');
  const sidebarViews = useExtensionContributions(sidebarViewExtensionPoint);
  const [navView, setNavView] = useState<string | null>(null);
  const [draggingSession, setDraggingSession] = useState<DraggedSessionPayload | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  const activeNavView = useMemo(() => {
    if (navView !== null && sidebarViews.some((entry) => entry.id === navView)) return navView;
    return sidebarViews[0]?.id ?? '';
  }, [navView, sidebarViews]);

  useEffect(() => {
    if (draggingSession === null) return;
    const clearDrag = (): void => setDraggingSession(null);
    window.addEventListener('dragend', clearDrag);
    return () => window.removeEventListener('dragend', clearDrag);
  }, [draggingSession]);

  const moveSession = useCallback(
    (sessionId: string, targetWorkspaceId: string): void => {
      setDraggingSession(null);
      onMoveSessionToWorkspace?.(sessionId, targetWorkspaceId);
    },
    [onMoveSessionToWorkspace],
  );

  const handleSessionDragStart = useCallback((payload: DraggedSessionPayload): void => {
    setDraggingSession(payload);
  }, []);

  const handleSessionDragEnd = useCallback((): void => {
    setDraggingSession(null);
  }, []);

  const sidebarScopeValue = useMemo(
    () => ({
      ...actions,
      onMoveSessionToWorkspace: onMoveSessionToWorkspace !== undefined ? moveSession : undefined,
      workspaces,
      panes,
      draggingSession,
      onSessionDragStart: handleSessionDragStart,
      onSessionDragEnd: handleSessionDragEnd,
    }),
    [
      actions,
      draggingSession,
      handleSessionDragEnd,
      handleSessionDragStart,
      moveSession,
      onMoveSessionToWorkspace,
      panes,
      workspaces,
    ],
  );

  // Focus conversation search when triggered via global Cmd/Ctrl+K shortcut.
  useEffect(() => {
    const focusFilter = (): void => {
      filterRef.current?.focus();
      filterRef.current?.select();
    };
    return focusSearchSignal.subscribe(focusFilter);
  }, []);

  const attentionBySession = useMemo(() => {
    const counts = new Map<string, number>();
    const now = Date.now();
    for (const request of pending) {
      if (request.expiresAt !== undefined && request.expiresAt <= now) continue;
      counts.set(request.sessionId, (counts.get(request.sessionId) ?? 0) + 1);
    }
    return counts;
  }, [pending]);

  const extVersion = useSyncExternalStore(
    runtime.sessionExtensions.subscribe,
    runtime.sessionExtensions.getSnapshot,
    runtime.sessionExtensions.getSnapshot,
  );

  const activeList = useMemo(() => {
    void extVersion;
    const base = view === 'archived' ? archivedSessions : sessions;
    return runtime.sessionExtensions.applySorts(
      runtime.sessionExtensions.applyFilters(base, { view, filter }),
      { view, filter },
    );
  }, [archivedSessions, extVersion, filter, runtime, sessions, view]);

  const groups = useMemo(
    () => groupSessionsByWorkspace(activeList, workspaces, filter, view === 'active'),
    [activeList, filter, view, workspaces],
  );

  const paneEntries = useMemo(
    () => (view === 'active' ? groupTopLevelPanes(panes, activeList, workspaces, filter) : []),
    [activeList, filter, panes, view, workspaces],
  );

  const workspaceTones = useMemo(() => assignWorkspaceTones(workspaces), [workspaces]);

  return {
    ...actions,
    sessions,
    archivedSessions,
    workspaces,
    panes,
    pending,
    selectedId,
    openPaneIds,
    activePaneId,
    loading,
    error,
    filter,
    setFilter,
    view,
    setView,
    sidebarViews,
    navView,
    setNavView,
    filterRef,
    activeNavView,
    attentionBySession,
    activeList,
    groups,
    paneEntries,
    workspaceTones,
    sidebarScopeValue,
  };
}

export type SessionsSidebarModel = ReturnType<typeof useSessionsSidebarModel>;

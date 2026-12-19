import type { AttentionRequest, Pane, Session, Workspace } from '@dirijen/web-sdk';
import {
  applySessionFilters,
  applySessionSorts,
  getSessionExtensionsSnapshot,
  sidebarViewExtensionPoint,
  subscribeSessionExtensions,
} from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import {
  ActionMenuItems,
  Alert,
  AlertDescription,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  IconButton,
  Kbd,
  Overridable,
  PluginErrorBoundary,
  ScrollArea,
  SearchInput,
  SegmentedControl,
  Skeleton,
  Slot,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import {
  ArrowsClockwise,
  Columns,
  DotsThree,
  FolderPlus,
  GearSix,
  Plus,
  PuzzlePiece,
  ShieldCheck,
  SignOut,
  Swatches,
  X,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { modKeyLabel } from '../lib/platform.ts';
import { focusSearchSignal } from '../lib/shell-signals.ts';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import { paneBlueprintLabel, sidebarPaneBlueprints } from '../thread/pane-template-registry.ts';
import { PaneSection } from './pane-section.tsx';
import type { DraggedSessionPayload } from './session-drag.ts';
import { SidebarActionsProvider, type SidebarActions as SidebarActionsShape } from './sidebar-context.tsx';
import { WorkspaceGroupSection } from './workspace-group.tsx';
import { groupSessionsByWorkspace, groupTopLevelPanes } from './workspace-grouping.ts';
import { assignWorkspaceTones, workspaceToneByIndex } from './workspace-tone.ts';

/** Shared sidebar action port, re-exported for Shell's wire-up. */
export type { SidebarActions } from './sidebar-context.tsx';

export interface SidebarTabSpec {
  readonly id: string;
  readonly dataUi: string;
  readonly label: (counts: { readonly workspaces: number; readonly panes: number }) => string;
}

/** Declarative sidebar navigation tabs registry (also self-hosted on `sidebarViewExtensionPoint`). */
export const SIDEBAR_TABS: readonly SidebarTabSpec[] = [
  {
    id: 'workspaces',
    dataUi: 'sidebar-view-workspaces',
    label: ({ workspaces }) => `Workspaces (${workspaces})`,
  },
  {
    id: 'panes',
    dataUi: 'sidebar-view-panes',
    label: ({ panes }) => `Panes (${panes})`,
  },
];

let builtinSidebarViewsRegistered = false;
function ensureBuiltinSidebarViews(): void {
  if (builtinSidebarViewsRegistered) return;
  builtinSidebarViewsRegistered = true;
  sidebarViewExtensionPoint.contribute({
    id: 'workspaces',
    pluginId: 'host',
    layer: 'builtin',
    priority: 0,
    order: 10,
    spec: {
      id: 'workspaces',
      dataUi: 'sidebar-view-workspaces',
      label: ({ workspaces }) => `Workspaces (${workspaces})`,
      render: () => null,
    },
  });
  sidebarViewExtensionPoint.contribute({
    id: 'panes',
    pluginId: 'host',
    layer: 'builtin',
    priority: 0,
    order: 20,
    spec: {
      id: 'panes',
      dataUi: 'sidebar-view-panes',
      label: ({ panes }) => `Panes (${panes})`,
      render: () => null,
    },
  });
}

ensureBuiltinSidebarViews();

interface SessionsSidebarProps {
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
  readonly actions: SidebarActionsShape;
}

/**
 * The sessions sidebar: a clean 2-level list grouped by Workspace with optional
 * workspace focus filtering, inline folder/worktree filter pills, and crisp
 * branch context badges per conversation.
 */
export function SessionsSidebar({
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
  const {
    onOpenPane,
    onCreatePane,
    onEditPane,
    onDeletePane,
    onAssignSessionToPane,
    onRemoveSessionFromPane,
    onRefresh,
    onCreate,
    onCreateWorkspace,
    onOpenSettings,
    onOpenPolicy,
    onOpenPlugins,
    onOpenGallery,
    onLogout,
    onMoveSessionToWorkspace,
    onNavigated,
  } = actions;

  const [filter, setFilter] = useState('');
  const [view, setView] = useState<'active' | 'archived'>('active');
  const sidebarViews = useExtensionContributions(sidebarViewExtensionPoint);
  const [navView, setNavView] = useState<string>('workspaces');
  const [draggingSession, setDraggingSession] = useState<DraggedSessionPayload | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  const activeNavView = useMemo(() => {
    if (sidebarViews.some((entry) => entry.id === navView)) return navView;
    return sidebarViews[0]?.id ?? 'workspaces';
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
    subscribeSessionExtensions,
    getSessionExtensionsSnapshot,
    getSessionExtensionsSnapshot,
  );

  const activeList = useMemo(() => {
    void extVersion;
    const base = view === 'archived' ? archivedSessions : sessions;
    return applySessionSorts(applySessionFilters(base, { view, filter }), { view, filter });
  }, [archivedSessions, extVersion, filter, sessions, view]);

  const groups = useMemo(
    () => groupSessionsByWorkspace(activeList, workspaces, filter, view === 'active'),
    [activeList, filter, view, workspaces],
  );

  const paneEntries = useMemo(
    () => (view === 'active' ? groupTopLevelPanes(panes, activeList, workspaces, filter) : []),
    [activeList, filter, panes, view, workspaces],
  );

  const workspaceTones = useMemo(() => assignWorkspaceTones(workspaces), [workspaces]);

  return (
    <SidebarActionsProvider value={sidebarScopeValue}>
      <aside
        aria-label="Conversations"
        data-ui="sessions-sidebar"
        className="@container/sidebar flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground"
      >
        <div
          data-slot="sidebar-header"
          className="flex h-10 shrink-0 items-center gap-1 border-b border-sidebar-border px-2.5 select-none touch-or-compact:h-11 @[200px]/sidebar:px-3"
        >
          <span className="min-w-0 flex-1 truncate text-ui-md font-semibold tracking-tight">Dirijen</span>
          {onCreate === undefined ? null : (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="New conversation"
              onClick={onCreate}
              className="h-7 gap-1 rounded-md px-1.5 font-medium text-muted-foreground hover:text-foreground touch-or-compact:h-9 @[210px]/sidebar:px-2"
            >
              <Plus size={14} aria-hidden="true" />
              <span className="hidden @[210px]/sidebar:inline">New chat</span>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                label="Workspace and pane actions"
                size="icon-sm"
                data-ui="sidebar-new-menu"
                className="text-muted-foreground hover:text-foreground touch-or-compact:size-9"
              >
                <DotsThree size={15} aria-hidden="true" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {onCreatePane === undefined ? null : (
                <DropdownMenuItem data-ui="sidebar-new-pane" onSelect={() => onCreatePane()}>
                  <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span>New pane…</span>
                </DropdownMenuItem>
              )}
              {onCreateWorkspace === undefined ? null : (
                <DropdownMenuItem data-ui="sidebar-new-workspace" onSelect={onCreateWorkspace}>
                  <FolderPlus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span>New workspace…</span>
                </DropdownMenuItem>
              )}
              {onCreatePane !== undefined || onCreateWorkspace !== undefined ? (
                <DropdownMenuSeparator />
              ) : null}
              <DropdownMenuItem data-ui="sidebar-refresh" onSelect={onRefresh}>
                <ArrowsClockwise size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Refresh list</span>
              </DropdownMenuItem>
              <ActionMenuItems location="sidebar.actions.menu" scope={{ surface: 'sidebar' }} />
            </DropdownMenuContent>
          </DropdownMenu>
          {onNavigated === undefined ? null : (
            <IconButton
              label="Close conversations"
              size="icon-sm"
              onClick={onNavigated}
              className="text-muted-foreground hover:text-foreground touch-or-compact:size-9"
            >
              <X size={14} aria-hidden="true" />
            </IconButton>
          )}
        </div>

        <Tabs
          value={activeNavView}
          onValueChange={(next) => {
            const matched = sidebarViews.find((tab) => tab.id === next);
            setNavView(matched ? matched.id : 'workspaces');
            if (next !== 'workspaces') setView('active');
          }}
          className="min-h-0 flex-1 flex-col gap-0 touch-or-compact:gap-0"
        >
          <div className="shrink-0 space-y-2 px-2.5 py-2">
            <Slot id="sidebar.header" className="flex flex-wrap items-center gap-1" />
            <TabsList aria-label="Sidebar sections" data-ui="sidebar-view-tabs" className="w-full">
              {sidebarViews.map((tab) => (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  data-ui={tab.spec.dataUi ?? `sidebar-view-${tab.id}`}
                  className="flex-1"
                >
                  {tab.spec.label({
                    workspaces: workspaces.length,
                    panes: panes.length,
                    sessions: sessions.length,
                  })}
                </TabsTrigger>
              ))}
            </TabsList>
            <SearchInput
              ref={filterRef}
              value={filter}
              onValueChange={setFilter}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                const rows = Array.from(
                  document.querySelectorAll<HTMLElement>(
                    '[data-ui="sessions-sidebar"] [data-ui="sidebar-session-row"]',
                  ),
                );
                if (rows.length === 0) return;
                event.preventDefault();
                const target = event.key === 'ArrowDown' ? rows[0] : rows[rows.length - 1];
                target?.focus();
              }}
              placeholder="Search chats…"
              aria-label="Filter conversations"
              clearLabel="Clear filter"
              trailingHint={<Kbd className="hidden wide:inline-flex">{`${modKeyLabel()}K`}</Kbd>}
              className="bg-background/60 compact:text-ui-md"
            />

            {activeNavView === 'workspaces' && (archivedSessions.length > 0 || view === 'archived') ? (
              <SegmentedControl
                aria-label="Conversation status filter"
                fullWidth
                value={view}
                onValueChange={setView}
                options={[
                  { value: 'active', label: `Active (${sessions.length})` },
                  { value: 'archived', label: `Archived (${archivedSessions.length})` },
                ]}
              />
            ) : null}
          </div>

          {error === null ? null : (
            <div className="px-2.5 pb-2">
              <Alert variant="destructive" className="px-3 py-2">
                <AlertDescription className="text-ui-xs">{error}</AlertDescription>
              </Alert>
            </div>
          )}

          <ScrollArea className="min-h-0 flex-1">
            {sidebarViews.some((entry) => entry.id === 'workspaces' && entry.layer === 'builtin') ? (
              <TabsContent value="workspaces">
                <nav aria-label="Conversation history" className="px-2 pt-0.5 pb-3">
                  {loading && activeList.length === 0 ? (
                    <div className="space-y-2 px-2 py-2">
                      <Skeleton className="h-4 w-24" />
                      <Skeleton className="h-8 w-full rounded-md" />
                      <Skeleton className="h-8 w-full rounded-md" />
                      <span className="sr-only">Loading…</span>
                    </div>
                  ) : groups.length === 0 ? (
                    <div className="py-2">
                      <Overridable
                        id="sidebar.empty.workspaces"
                        props={{ filter, view }}
                        fallback={() => (
                          <EmptyState
                            variant="list"
                            title={
                              filter.trim() !== ''
                                ? `No matches for "${filter.trim()}"`
                                : view === 'archived'
                                  ? 'No archived chats'
                                  : 'No conversations yet'
                            }
                            {...(filter.trim() !== ''
                              ? {}
                              : {
                                  hint:
                                    view === 'archived'
                                      ? 'Archived conversations will appear here.'
                                      : 'Start a new conversation to see it grouped by workspace.',
                                })}
                            {...(filter.trim() !== ''
                              ? {
                                  action: (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setFilter('')}
                                      className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
                                    >
                                      Clear search
                                    </Button>
                                  ),
                                }
                              : view !== 'archived' && onCreate !== undefined
                                ? {
                                    action: (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={onCreate}
                                        className="min-h-9 gap-1 touch-or-compact:min-h-11"
                                      >
                                        <Plus size={13} aria-hidden="true" />
                                        <span>New conversation</span>
                                      </Button>
                                    ),
                                  }
                                : {})}
                          />
                        )}
                      />
                    </div>
                  ) : (
                    groups.map((group, groupIndex) => (
                      <WorkspaceGroupSection
                        key={group.workspace.id}
                        group={group}
                        tone={workspaceTones.get(group.workspace.id) ?? workspaceToneByIndex(groupIndex)}
                        view={view}
                        selectedId={selectedId}
                        openPaneIds={openPaneIds}
                        attentionBySession={attentionBySession}
                        forceExpanded={filter.trim() !== ''}
                      />
                    ))
                  )}
                </nav>
              </TabsContent>
            ) : null}

            {sidebarViews.some((entry) => entry.id === 'panes' && entry.layer === 'builtin') ? (
              <TabsContent value="panes">
                <div className="px-2 pt-0.5 pb-3">
                  {loading && panes.length === 0 ? (
                    <div className="space-y-2 px-2 py-3">
                      <Skeleton className="h-4 w-24" />
                      <Skeleton className="h-11 w-full rounded-lg" />
                      <span className="sr-only">Loading…</span>
                    </div>
                  ) : paneEntries.length === 0 ? (
                    <div className="py-2">
                      <Overridable
                        id="sidebar.empty.panes"
                        props={{ filter, onCreatePane }}
                        fallback={() =>
                          filter.trim() !== '' ? (
                            <EmptyState
                              variant="list"
                              title={`No matches for "${filter.trim()}"`}
                              action={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setFilter('')}
                                  className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
                                >
                                  Clear search
                                </Button>
                              }
                            />
                          ) : (
                            <div data-ui="sidebar-empty-panes" className="px-2.5 py-3">
                              <p className="text-ui-xs font-medium text-foreground/90">Saved layouts</p>
                              <p className="mt-0.5 text-ui-xs text-muted-foreground">
                                Pin sessions across repos into a reusable split view:
                              </p>
                              <div className="mt-2.5 space-y-1.5">
                                {sidebarPaneBlueprints(3).map((template) => (
                                  <Button
                                    key={template.id}
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-ui="pane-blueprint"
                                    data-template-id={template.id}
                                    disabled={onCreatePane === undefined}
                                    onClick={() => onCreatePane?.(undefined, template.id)}
                                    className="h-auto min-h-9 w-full justify-between gap-2 px-2.5 py-2 font-normal touch-or-compact:min-h-11"
                                  >
                                    <span className="flex min-w-0 items-center gap-2.5">
                                      <PaneTemplatePreview
                                        template={template.id}
                                        size="md"
                                        className="shrink-0 text-muted-foreground"
                                      />
                                      <span className="truncate text-ui-sm">
                                        {paneBlueprintLabel(template)}
                                      </span>
                                    </span>
                                    <Plus
                                      size={14}
                                      className="shrink-0 text-muted-foreground"
                                      aria-hidden="true"
                                    />
                                  </Button>
                                ))}
                              </div>
                              {onCreatePane === undefined ? null : (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => onCreatePane()}
                                  className="mt-1 min-h-9 w-full justify-start gap-1 px-2 text-muted-foreground touch-or-compact:min-h-11"
                                >
                                  <Plus size={13} aria-hidden="true" />
                                  <span>Custom layout…</span>
                                </Button>
                              )}
                            </div>
                          )
                        }
                      />
                    </div>
                  ) : onOpenPane !== undefined &&
                    onCreatePane !== undefined &&
                    onEditPane !== undefined &&
                    onDeletePane !== undefined &&
                    onAssignSessionToPane !== undefined &&
                    onRemoveSessionFromPane !== undefined ? (
                    <PaneSection
                      entries={paneEntries}
                      activePaneId={activePaneId}
                      selectedId={selectedId}
                      onOpenPane={onOpenPane}
                      onEditPane={onEditPane}
                      onDeletePane={onDeletePane}
                      onAssignSessionToPane={onAssignSessionToPane}
                      onRemoveSessionFromPane={onRemoveSessionFromPane}
                      onNavigated={onNavigated}
                    />
                  ) : null}
                </div>
              </TabsContent>
            ) : null}

            {sidebarViews
              .filter(
                (entry) => entry.layer !== 'builtin' || (entry.id !== 'workspaces' && entry.id !== 'panes'),
              )
              .map((entry) => (
                <TabsContent key={entry.id} value={entry.id}>
                  <PluginErrorBoundary pluginId={entry.pluginId} resetKey={`${entry.pluginId}:${entry.id}`}>
                    {renderWithPluginSdk(entry.sdk, entry.spec.render({ filter, loading, error }))}
                  </PluginErrorBoundary>
                </TabsContent>
              ))}
          </ScrollArea>
        </Tabs>

        {onOpenSettings !== undefined ||
        onOpenPolicy !== undefined ||
        onOpenPlugins !== undefined ||
        onOpenGallery !== undefined ||
        onLogout !== undefined ? (
          <div className="flex shrink-0 flex-col border-t border-sidebar-border">
            <Slot id="sidebar.footer" className="flex flex-wrap items-center gap-1 px-2 pt-2" />
            <div className="flex shrink-0 items-center gap-1 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Settings"
                data-ui="sidebar-settings-button"
                onClick={() => {
                  onNavigated?.();
                  onOpenSettings?.('general');
                }}
                className="min-w-0 flex-1 justify-between gap-2 text-muted-foreground touch-or-compact:h-9 hover:text-foreground"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <GearSix size={15} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">Settings</span>
                </span>
                <Kbd className="hidden wide:inline-flex">{`${modKeyLabel()},`}</Kbd>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Workspace tools and account"
                    data-ui="sidebar-footer-menu"
                    className="size-8 shrink-0 text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
                  >
                    <DotsThree size={15} aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="end" className="w-52">
                  {onOpenSettings !== undefined ? (
                    <DropdownMenuItem
                      data-ui="sidebar-menu-settings"
                      onSelect={() => {
                        onNavigated?.();
                        onOpenSettings('general');
                      }}
                    >
                      <GearSix size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>Settings…</span>
                    </DropdownMenuItem>
                  ) : null}
                  {onOpenPolicy === undefined ? null : (
                    <DropdownMenuItem
                      data-ui="sidebar-menu-policy"
                      onSelect={() => {
                        onNavigated?.();
                        onOpenPolicy();
                      }}
                    >
                      <ShieldCheck size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>Policy rules…</span>
                    </DropdownMenuItem>
                  )}
                  {onOpenPlugins === undefined ? null : (
                    <DropdownMenuItem
                      data-ui="sidebar-menu-plugins"
                      onSelect={() => {
                        onNavigated?.();
                        onOpenPlugins();
                      }}
                    >
                      <PuzzlePiece size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>Plugins…</span>
                    </DropdownMenuItem>
                  )}
                  {onOpenGallery === undefined ? null : (
                    <DropdownMenuItem
                      data-ui="sidebar-menu-gallery"
                      onSelect={() => {
                        onNavigated?.();
                        onOpenGallery();
                      }}
                    >
                      <Swatches size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>UI Component Gallery</span>
                    </DropdownMenuItem>
                  )}
                  {onLogout !== undefined &&
                  (onOpenSettings !== undefined ||
                    onOpenPolicy !== undefined ||
                    onOpenPlugins !== undefined ||
                    onOpenGallery !== undefined) ? (
                    <DropdownMenuSeparator />
                  ) : null}
                  {onLogout === undefined ? null : (
                    <DropdownMenuItem variant="destructive" data-ui="sidebar-menu-logout" onSelect={onLogout}>
                      <SignOut size={14} className="shrink-0" aria-hidden="true" />
                      <span>Sign out</span>
                    </DropdownMenuItem>
                  )}
                  <ActionMenuItems location="sidebar.footer.menu" scope={{ surface: 'sidebar' }} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        ) : null}
      </aside>
    </SidebarActionsProvider>
  );
}

import type { AttentionRequest, Session, Workspace } from '@dirijen/web-sdk';
import {
  applySessionFilters,
  applySessionSorts,
  getSessionExtensionsSnapshot,
  subscribeSessionExtensions,
} from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Button,
  EmptyState,
  IconButton,
  ScrollArea,
  SearchInput,
  SegmentedControl,
  Skeleton,
  Slot,
} from '@dirijen/web-sdk/ui';
import {
  ArrowsClockwise,
  ChatCircleDots,
  FolderPlus,
  Plus,
  PuzzlePiece,
  ShieldCheck,
  SignOut,
  Sparkle,
  X,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { DraggedSessionPayload } from './session-drag.ts';
import { WorkspaceGroupSection } from './workspace-group.tsx';
import { groupSessionsByWorkspace } from './workspace-grouping.ts';
import { assignWorkspaceTones, workspaceToneByIndex } from './workspace-tone.ts';

interface SessionsSidebarProps {
  sessions: readonly Session[];
  archivedSessions?: readonly Session[];
  workspaces: readonly Workspace[];
  pending: readonly AttentionRequest[];
  selectedId: string | null;
  loading: boolean;
  error: string | null;
  onSelect: (sessionId: string) => void;
  onRefresh: () => void;
  onCreate?: (() => void) | undefined;
  onCreateInWorkspace?: ((cwd: string, workspaceId: string) => void) | undefined;
  onCreateWorkspace?: (() => void) | undefined;
  onEditWorkspace?: ((workspace: Workspace) => void) | undefined;
  onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
  onOpenPolicy?: (() => void) | undefined;
  onOpenPlugins?: (() => void) | undefined;
  onOpenGallery?: (() => void) | undefined;
  onLogout?: (() => void) | undefined;
  onRenameSession?: ((session: Session) => void) | undefined;
  onArchiveSession?: ((session: Session) => void) | undefined;
  onDeleteSession?: ((session: Session) => void) | undefined;
  onMoveSessionToWorkspace?: ((sessionId: string, targetWorkspaceId: string) => void) | undefined;
  /** Compact only: close the drawer after a selection or from header. */
  onNavigated?: (() => void) | undefined;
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
  pending,
  selectedId,
  loading,
  error,
  onSelect,
  onRefresh,
  onCreate,
  onCreateInWorkspace,
  onCreateWorkspace,
  onEditWorkspace,
  onCreateWorktree,
  onOpenPolicy,
  onOpenPlugins,
  onOpenGallery,
  onLogout,
  onRenameSession,
  onArchiveSession,
  onDeleteSession,
  onMoveSessionToWorkspace,
  onNavigated,
}: SessionsSidebarProps) {
  const [filter, setFilter] = useState('');
  const [view, setView] = useState<'active' | 'archived'>('active');
  const [draggingSession, setDraggingSession] = useState<DraggedSessionPayload | null>(null);
  const [dragOverWorkspaceId, setDragOverWorkspaceId] = useState<string | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (draggingSession === null) return;
    const clearDrag = (): void => {
      setDraggingSession(null);
      setDragOverWorkspaceId(null);
    };
    window.addEventListener('dragend', clearDrag);
    return () => window.removeEventListener('dragend', clearDrag);
  }, [draggingSession]);

  const moveSession = (sessionId: string, targetWorkspaceId: string): void => {
    setDraggingSession(null);
    setDragOverWorkspaceId(null);
    onMoveSessionToWorkspace?.(sessionId, targetWorkspaceId);
  };

  // Focus conversation search when triggered via global Cmd/Ctrl+K shortcut.
  useEffect(() => {
    const focusFilter = (): void => {
      filterRef.current?.focus();
      filterRef.current?.select();
    };
    window.addEventListener('dirijen:focus-search', focusFilter);
    return () => window.removeEventListener('dirijen:focus-search', focusFilter);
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

  const workspaceTones = useMemo(() => assignWorkspaceTones(workspaces), [workspaces]);

  return (
    <aside
      aria-label="Conversations"
      className="@container/sidebar flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground pt-[env(safe-area-inset-top)]"
    >
      <div
        data-slot="sidebar-header"
        className="flex h-12 shrink-0 items-center gap-1 border-b border-sidebar-border px-2.5 @[200px]/sidebar:gap-1.5 @[200px]/sidebar:px-3"
      >
        <span className="min-w-0 flex-1 truncate text-ui-lg font-semibold tracking-tight">Dirijen</span>
        {onCreate === undefined ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label="New conversation"
            onClick={onCreate}
            className="gap-1 px-1.5 font-medium @[210px]/sidebar:px-2"
          >
            <Plus size={13} weight="bold" aria-hidden="true" />
            <span className="hidden @[210px]/sidebar:inline">New chat</span>
          </Button>
        )}
        {onCreateWorkspace === undefined ? null : (
          <IconButton
            label="New workspace"
            size="icon-sm"
            onClick={onCreateWorkspace}
            className="text-muted-foreground hover:text-foreground"
          >
            <FolderPlus size={14} aria-hidden="true" />
          </IconButton>
        )}
        <IconButton
          label="Refresh conversations"
          size="icon-sm"
          onClick={onRefresh}
          className="text-muted-foreground hover:text-foreground"
        >
          <ArrowsClockwise size={14} aria-hidden="true" />
        </IconButton>
        {onNavigated === undefined ? null : (
          <IconButton
            label="Close conversations"
            size="icon-sm"
            onClick={onNavigated}
            className="text-muted-foreground hover:text-foreground"
          >
            <X size={14} aria-hidden="true" />
          </IconButton>
        )}
      </div>

      <div className="shrink-0 space-y-2 px-2.5 py-2">
        <Slot id="sidebar.header" className="flex flex-wrap items-center gap-1" />
        <SearchInput
          ref={filterRef}
          value={filter}
          onValueChange={setFilter}
          placeholder="Search chats…"
          aria-label="Filter conversations"
          clearLabel="Clear filter"
          trailingHint={
            <kbd className="hidden rounded border border-border bg-muted/60 px-1 py-0.5 font-mono text-[10px] text-muted-foreground wide:inline">
              ⌘K
            </kbd>
          }
          className="bg-background/60 compact:text-ui-md"
        />

        {archivedSessions.length > 0 || view === 'archived' ? (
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
        <nav aria-label="Conversation history" className="px-2 pb-3">
          {loading && activeList.length === 0 ? (
            <div className="space-y-2 px-2 py-3">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-11 w-full rounded-lg" />
              <Skeleton className="h-11 w-full rounded-lg" />
              <span className="sr-only">Loading…</span>
            </div>
          ) : groups.length === 0 ? (
            <div className="py-2">
              <EmptyState
                size="compact"
                surface="card"
                icon={<ChatCircleDots size={16} aria-hidden="true" />}
                title={
                  filter.trim() !== ''
                    ? 'No matching chats'
                    : view === 'archived'
                      ? 'No archived chats'
                      : 'No conversations yet'
                }
                hint={
                  filter.trim() !== ''
                    ? 'Try a different keyword or clear the search filter.'
                    : view === 'archived'
                      ? 'Archived conversations will appear here.'
                      : 'Start a new conversation to see it grouped by workspace.'
                }
              />
            </div>
          ) : (
            groups.map((group, groupIndex) => (
              <WorkspaceGroupSection
                key={group.workspace.id}
                group={group}
                workspaces={workspaces}
                tone={workspaceTones.get(group.workspace.id) ?? workspaceToneByIndex(groupIndex)}
                view={view}
                selectedId={selectedId}
                attentionBySession={attentionBySession}
                draggingSession={draggingSession}
                isDropTarget={dragOverWorkspaceId === group.workspace.id}
                onSelect={onSelect}
                onNavigated={onNavigated}
                onCreateInWorkspace={onCreateInWorkspace}
                onEditWorkspace={onEditWorkspace}
                onCreateWorktree={onCreateWorktree}
                onRenameSession={onRenameSession}
                onArchiveSession={onArchiveSession}
                onDeleteSession={onDeleteSession}
                onMoveSessionToWorkspace={moveSession}
                onSessionDragStart={(payload) => {
                  setDraggingSession(payload);
                  setDragOverWorkspaceId(null);
                }}
                onSessionDragEnd={() => {
                  setDraggingSession(null);
                  setDragOverWorkspaceId(null);
                }}
                onDragOverWorkspace={(workspaceId) => setDragOverWorkspaceId(workspaceId)}
                onDragLeaveWorkspace={(workspaceId) =>
                  setDragOverWorkspaceId((prev) => (prev === workspaceId ? null : prev))
                }
                onDropSessionOnWorkspace={(targetWorkspaceId, payload) => {
                  if (payload.sourceWorkspaceId !== targetWorkspaceId) {
                    moveSession(payload.sessionId, targetWorkspaceId);
                  }
                }}
              />
            ))
          )}
        </nav>
      </ScrollArea>

      {onOpenPolicy !== undefined ||
      onOpenPlugins !== undefined ||
      onOpenGallery !== undefined ||
      onLogout !== undefined ? (
        <div className="flex shrink-0 flex-col border-t border-sidebar-border">
          <Slot id="sidebar.footer" className="flex flex-wrap items-center gap-1 px-2 pt-2" />
          <div className="flex shrink-0 items-center gap-1 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            {onOpenPolicy === undefined ? null : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onOpenPolicy}
                title="View or customize automatic approval rules"
                className="min-w-0 flex-1 justify-start gap-2 text-muted-foreground hover:text-foreground"
              >
                <ShieldCheck size={15} aria-hidden="true" />
                <span className="truncate">Policy rules…</span>
              </Button>
            )}
            {onOpenPlugins === undefined ? null : (
              <IconButton
                label="Plugins"
                size="icon-sm"
                onClick={onOpenPlugins}
                className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <PuzzlePiece size={14} aria-hidden="true" />
              </IconButton>
            )}
            {onOpenGallery === undefined ? null : (
              <IconButton
                label="UI components gallery"
                size="icon-sm"
                onClick={onOpenGallery}
                className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <Sparkle size={14} aria-hidden="true" />
              </IconButton>
            )}
            {onLogout === undefined ? null : (
              <IconButton
                label="Sign out"
                size="icon-sm"
                onClick={onLogout}
                className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <SignOut size={14} aria-hidden="true" />
              </IconButton>
            )}
          </div>
        </div>
      ) : null}
    </aside>
  );
}

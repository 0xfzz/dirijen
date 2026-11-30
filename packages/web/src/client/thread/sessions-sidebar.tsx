import {
  Archive,
  ArrowsClockwise,
  DotsThree,
  FolderSimple,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  ShieldWarning,
  Trash,
  Tray,
  X,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { IconButton } from '@/components/icon-button.tsx';
import { StatusBadge, StatusDot, sessionTone } from '@/components/status-badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Input } from '@/components/ui/input.tsx';
import { ScrollArea } from '@/components/ui/scroll-area.tsx';
import { cn } from '@/lib/utils.ts';
import type { AttentionRequest, Session, Workspace } from '../../shared/api.ts';
import { folderName, formatRelativeTime, shortPath } from '../lib/format.ts';
import { sessionListTitle, sessionStateLabel } from './session-title.ts';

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
  onOpenPolicy?: (() => void) | undefined;
  onRenameSession?: ((session: Session) => void) | undefined;
  onArchiveSession?: ((session: Session) => void) | undefined;
  onDeleteSession?: ((session: Session) => void) | undefined;
  /** Compact only: close the drawer after a selection or from header. */
  onNavigated?: (() => void) | undefined;
}

/**
 * The sessions sidebar: conversations grouped by folder, sorted newest-first,
 * with relative timestamps, live status dots, quick rename/archive/delete
 * actions, active/archived filter, and Cmd/Ctrl+K search.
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
  onOpenPolicy,
  onRenameSession,
  onArchiveSession,
  onDeleteSession,
  onNavigated,
}: SessionsSidebarProps) {
  const [filter, setFilter] = useState('');
  const [view, setView] = useState<'active' | 'archived'>('active');
  const filterRef = useRef<HTMLInputElement>(null);

  // Cmd/Ctrl+K focuses conversation search from anywhere in the shell.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        filterRef.current?.focus();
        filterRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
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

  const workspaceByCwd = useMemo(() => {
    const names = new Map<string, string>();
    for (const workspace of workspaces) names.set(workspace.cwd, workspace.name);
    return names;
  }, [workspaces]);

  const activeList = view === 'archived' ? archivedSessions : sessions;

  const groups = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const visible = activeList.filter((session) => {
      if (query === '') return true;
      return (
        sessionListTitle(session).toLowerCase().includes(query) ||
        session.adapterId.toLowerCase().includes(query) ||
        session.cwd.toLowerCase().includes(query)
      );
    });

    const byFolder = new Map<string, Session[]>();
    for (const session of visible) {
      const key = session.cwd;
      const list = byFolder.get(key);
      if (list === undefined) byFolder.set(key, [session]);
      else list.push(session);
    }

    return [...byFolder.entries()].map(([cwd, list]) => ({
      cwd,
      label: workspaceByCwd.get(cwd) ?? folderName(cwd),
      hintPath: shortPath(cwd, 3),
      sessions: list,
    }));
  }, [activeList, filter, workspaceByCwd]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-sidebar-border px-3">
        <span className="min-w-0 flex-1 truncate text-ui-lg font-semibold tracking-tight">Dirijen</span>
        {onCreate === undefined ? null : (
          <IconButton label="New conversation" size="icon-sm" onClick={onCreate}>
            <Plus size={16} aria-hidden="true" />
          </IconButton>
        )}
        <IconButton label="Refresh conversations" size="icon-sm" onClick={onRefresh}>
          <ArrowsClockwise size={15} aria-hidden="true" />
        </IconButton>
        {onNavigated === undefined ? null : (
          <IconButton label="Close conversations" size="icon-sm" onClick={onNavigated}>
            <X size={15} aria-hidden="true" />
          </IconButton>
        )}
      </div>

      <div className="shrink-0 space-y-2 px-2.5 py-2">
        <div className="relative">
          <MagnifyingGlass
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={filterRef}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter conversations…"
            aria-label="Filter conversations"
            className="h-8 bg-background/60 pr-12 pl-8 text-ui-md max-compact:text-base"
          />
          {filter === '' ? (
            <kbd className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border border-border bg-muted/60 px-1 py-0.5 font-mono text-[10px] text-muted-foreground wide:inline">
              ⌘K
            </kbd>
          ) : (
            <button
              type="button"
              aria-label="Clear filter"
              onClick={() => setFilter('')}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>

        {archivedSessions.length > 0 || view === 'archived' ? (
          <div className="grid grid-cols-2 gap-1 rounded-md bg-muted/50 p-0.5 text-ui-2xs">
            <button
              type="button"
              onClick={() => setView('active')}
              className={cn(
                'rounded px-2 py-1 font-medium transition-colors',
                view === 'active'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              Active ({sessions.length})
            </button>
            <button
              type="button"
              onClick={() => setView('archived')}
              className={cn(
                'rounded px-2 py-1 font-medium transition-colors',
                view === 'archived'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              Archived ({archivedSessions.length})
            </button>
          </div>
        ) : null}
      </div>

      {error === null ? null : (
        <div role="alert" className="px-3 pb-2 text-ui-xs text-destructive">
          {error}
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        <div className="px-2 pb-3">
          {loading && activeList.length === 0 ? (
            <div className="px-2 py-3 text-ui-sm text-muted-foreground">Loading…</div>
          ) : groups.length === 0 ? (
            <div className="px-2 py-3 text-ui-sm text-muted-foreground">
              {filter.trim() !== ''
                ? 'No matching conversations.'
                : view === 'archived'
                  ? 'No archived conversations.'
                  : 'No conversations yet.'}
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.cwd} className="mb-3 last:mb-0">
                <div
                  title={group.cwd}
                  className="flex items-center justify-between gap-1.5 px-2 py-1 text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    <FolderSimple size={11} aria-hidden="true" className="shrink-0" />
                    <span className="truncate">{group.label}</span>
                  </span>
                  <span className="shrink-0 font-mono text-subtle-foreground">{group.sessions.length}</span>
                </div>
                <ul className="space-y-0.5">
                  {group.sessions.map((session) => {
                    const attention = attentionBySession.get(session.id) ?? 0;
                    const selected = session.id === selectedId;
                    const isActive = session.state === 'working' || session.state === 'starting';
                    const showStateWord = session.state !== 'idle';
                    const title = sessionListTitle(session);
                    const time = formatRelativeTime(session.updatedAt ?? session.createdAt);
                    const hasMenu =
                      onRenameSession !== undefined ||
                      onArchiveSession !== undefined ||
                      onDeleteSession !== undefined;

                    return (
                      <li key={session.id} className="group/row relative">
                        <button
                          type="button"
                          aria-current={selected ? 'true' : undefined}
                          onClick={() => {
                            onSelect(session.id);
                            onNavigated?.();
                          }}
                          className={cn(
                            'flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors',
                            hasMenu ? 'pr-8' : '',
                            'min-h-11 coarse:min-h-11',
                            selected
                              ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                              : 'hover:bg-sidebar-accent/60',
                          )}
                        >
                          <span className="flex items-center gap-1.5">
                            <span className="min-w-0 flex-1 truncate text-ui-md font-medium">{title}</span>
                            {attention > 0 ? (
                              <StatusBadge
                                tone="warning"
                                pulse
                                data-pending-attention={attention}
                                title={`${attention} attention request${attention === 1 ? '' : 's'} waiting`}
                              >
                                {`${attention} waiting`}
                              </StatusBadge>
                            ) : null}
                          </span>
                          <span className="flex items-center gap-1.5 text-ui-2xs text-muted-foreground">
                            <StatusDot
                              tone={sessionTone(session.state)}
                              pulse={isActive}
                              className="size-1.5"
                            />
                            {showStateWord ? (
                              <>
                                <span>{sessionStateLabel(session.state)}</span>
                                <span aria-hidden="true">·</span>
                              </>
                            ) : null}
                            <span className="min-w-0 flex-1 truncate">{session.adapterId}</span>
                            {time !== '' ? <span className="shrink-0 font-mono">{time}</span> : null}
                          </span>
                        </button>

                        {hasMenu ? (
                          <div
                            className={cn(
                              'absolute top-1.5 right-1.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100',
                              selected ? 'opacity-100' : '',
                            )}
                          >
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`Actions for ${title}`}
                                  className="size-6 text-muted-foreground hover:text-foreground"
                                >
                                  <DotsThree size={15} weight="bold" aria-hidden="true" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-44">
                                {onRenameSession === undefined ? null : (
                                  <DropdownMenuItem onSelect={() => onRenameSession(session)}>
                                    <PencilSimple size={14} aria-hidden="true" />
                                    Rename…
                                  </DropdownMenuItem>
                                )}
                                {onArchiveSession === undefined ? null : (
                                  <DropdownMenuItem onSelect={() => onArchiveSession(session)}>
                                    {session.archived === true ? (
                                      <Tray size={14} aria-hidden="true" />
                                    ) : (
                                      <Archive size={14} aria-hidden="true" />
                                    )}
                                    {session.archived === true ? 'Restore' : 'Archive'}
                                  </DropdownMenuItem>
                                )}
                                {onDeleteSession === undefined ? null : (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                      variant="destructive"
                                      onSelect={() => onDeleteSession(session)}
                                    >
                                      <Trash size={14} aria-hidden="true" />
                                      Delete…
                                    </DropdownMenuItem>
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>
      </ScrollArea>

      {onOpenPolicy === undefined ? null : (
        <div className="shrink-0 border-t border-sidebar-border p-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenPolicy}
            className="w-full justify-start text-muted-foreground hover:text-foreground"
          >
            <ShieldWarning size={15} aria-hidden="true" />
            Policy rules…
          </Button>
        </div>
      )}
    </div>
  );
}

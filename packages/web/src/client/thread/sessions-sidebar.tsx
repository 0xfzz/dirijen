import { ArrowsClockwise, MagnifyingGlass, Plus, ShieldWarning, X } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { IconButton } from '@/components/icon-button.tsx';
import { StatusBadge, StatusDot, sessionTone } from '@/components/status-badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { ScrollArea } from '@/components/ui/scroll-area.tsx';
import { cn } from '@/lib/utils.ts';
import type { AttentionRequest, Session, Workspace } from '../../shared/api.ts';
import { sessionStateLabel } from './session-title.ts';

interface SessionsSidebarProps {
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  pending: readonly AttentionRequest[];
  selectedId: string | null;
  loading: boolean;
  error: string | null;
  onSelect: (sessionId: string) => void;
  onRefresh: () => void;
  onCreate?: (() => void) | undefined;
  onOpenPolicy?: (() => void) | undefined;
  /** Compact only: close the drawer after a selection or from header. */
  onNavigated?: (() => void) | undefined;
}

function titleFor(session: Session): string {
  const title = session.title;
  return title !== undefined && title.trim() !== '' ? title.trim() : 'Untitled conversation';
}

/**
 * The sessions sidebar: conversations grouped by workspace, clean status dots,
 * search filter with clear button, and a subtle footer for global policy rules.
 */
export function SessionsSidebar({
  sessions,
  workspaces,
  pending,
  selectedId,
  loading,
  error,
  onSelect,
  onRefresh,
  onCreate,
  onOpenPolicy,
  onNavigated,
}: SessionsSidebarProps) {
  const [filter, setFilter] = useState('');

  const attentionBySession = useMemo(() => {
    const counts = new Map<string, number>();
    const now = Date.now();
    for (const request of pending) {
      if (request.expiresAt !== undefined && request.expiresAt <= now) continue;
      counts.set(request.sessionId, (counts.get(request.sessionId) ?? 0) + 1);
    }
    return counts;
  }, [pending]);

  const workspaceName = useMemo(() => {
    const names = new Map<string, string>();
    for (const workspace of workspaces) names.set(workspace.id, workspace.name);
    return names;
  }, [workspaces]);

  const groups = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const visible = sessions.filter((session) => {
      if (query === '') return true;
      return (
        titleFor(session).toLowerCase().includes(query) ||
        session.adapterId.toLowerCase().includes(query) ||
        session.cwd.toLowerCase().includes(query)
      );
    });

    const byWorkspace = new Map<string, Session[]>();
    for (const session of visible) {
      const list = byWorkspace.get(session.workspaceId);
      if (list === undefined) byWorkspace.set(session.workspaceId, [session]);
      else list.push(session);
    }

    return [...byWorkspace.entries()].map(([workspaceId, list]) => ({
      workspaceId,
      label: workspaceName.get(workspaceId) ?? list[0]?.cwd ?? 'workspace',
      sessions: list,
    }));
  }, [filter, sessions, workspaceName]);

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

      <div className="shrink-0 px-2.5 py-2">
        <div className="relative">
          <MagnifyingGlass
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter…"
            aria-label="Filter conversations"
            className="h-8 bg-background/60 pr-7 pl-8 text-ui-md max-compact:text-base"
          />
          {filter === '' ? null : (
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
      </div>

      {error === null ? null : (
        <div role="alert" className="px-3 pb-2 text-ui-xs text-destructive">
          {error}
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        <div className="px-2 pb-3">
          {loading && sessions.length === 0 ? (
            <div className="px-2 py-3 text-ui-sm text-muted-foreground">Loading…</div>
          ) : groups.length === 0 ? (
            <div className="px-2 py-3 text-ui-sm text-muted-foreground">
              {filter.trim() === '' ? 'No conversations yet.' : 'No matching conversations.'}
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.workspaceId} className="mb-3 last:mb-0">
                <div className="flex items-center justify-between gap-2 px-2 py-1 text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  <span className="min-w-0 truncate">{group.label}</span>
                  <span className="shrink-0 font-mono text-subtle-foreground">{group.sessions.length}</span>
                </div>
                <ul className="space-y-0.5">
                  {group.sessions.map((session) => {
                    const attention = attentionBySession.get(session.id) ?? 0;
                    const selected = session.id === selectedId;
                    const isActive = session.state === 'working' || session.state === 'starting';
                    const showStateWord = session.state !== 'idle';

                    return (
                      <li key={session.id}>
                        <button
                          type="button"
                          aria-current={selected ? 'true' : undefined}
                          onClick={() => {
                            onSelect(session.id);
                            onNavigated?.();
                          }}
                          className={cn(
                            'flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors',
                            'min-h-11 coarse:min-h-11',
                            selected
                              ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                              : 'hover:bg-sidebar-accent/60',
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 truncate text-ui-md font-medium">
                              {titleFor(session)}
                            </span>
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
                          </span>
                        </button>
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

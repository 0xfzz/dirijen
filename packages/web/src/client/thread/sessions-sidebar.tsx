import { useMemo, useState } from 'react';
import type { AttentionRequest, Session, Workspace } from '../../shared/api.ts';
import { ArrowsClockwise, MagnifyingGlass, Plus, X } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { ScrollArea } from '@/components/ui/scroll-area.tsx';
import { cn } from '@/lib/utils.ts';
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
  /** W5's new-conversation entry point. */
  onCreate?: (() => void) | undefined;
  /** Compact only: close the drawer after a selection. */
  onNavigated?: (() => void) | undefined;
}

function titleFor(session: Session): string {
  const title = session.title;
  return title !== undefined && title.trim() !== '' ? title.trim() : 'Untitled conversation';
}

function stateVariant(state: Session['state']): 'destructive-subtle' | 'warning-subtle' | 'info-subtle' | 'secondary' {
  if (state === 'blocked' || state === 'errored') return 'warning-subtle';
  if (state === 'working' || state === 'starting') return 'info-subtle';
  if (state === 'done') return 'destructive-subtle';
  return 'secondary';
}

/**
 * The sessions sidebar: conversations grouped by workspace, with an attention
 * badge, filterable by title/adapter.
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
  onNavigated,
}: SessionsSidebarProps) {
  const [filter, setFilter] = useState('');

  const attentionBySession = useMemo(() => {
    const counts = new Map<string, number>();
    const now = Date.now();
    for (const request of pending) {
      // An expired request is no longer something the user can act on, so it must
      // not keep a "waiting" badge lit. Full expiry rendering lives in the card.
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
      <div className="flex h-14 shrink-0 items-center gap-1.5 border-b border-sidebar-border px-3">
        <span className="min-w-0 flex-1 truncate text-ui-xl font-semibold">Conversations</span>
        {onCreate === undefined ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="New conversation"
            onClick={onCreate}
          >
            <Plus size={17} aria-hidden="true" />
          </Button>
        )}
        <Button type="button" variant="ghost" size="icon" aria-label="Refresh" onClick={onRefresh}>
          <ArrowsClockwise size={16} aria-hidden="true" />
        </Button>
      </div>

      <div className="shrink-0 px-3 py-2">
        <div className="relative">
          <MagnifyingGlass
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter"
            aria-label="Filter conversations"
            className="pl-8 text-ui-xl"
          />
        </div>
      </div>

      {error === null ? null : (
        <div role="alert" className="px-3 pb-2 text-ui-sm text-destructive">
          {error}
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        <div className="px-2 pb-3">
          {loading && sessions.length === 0 ? (
            <div className="px-2 py-3 text-ui-sm text-muted-foreground">Loading…</div>
          ) : groups.length === 0 ? (
            <div className="px-2 py-3 text-ui-sm text-muted-foreground">No conversations.</div>
          ) : (
            groups.map((group) => (
              <div key={group.workspaceId} className="mb-2">
                <div className="truncate px-2 py-1 text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  {group.label}
                </div>
                <ul className="space-y-0.5">
                  {group.sessions.map((session) => {
                    const attention = attentionBySession.get(session.id) ?? 0;
                    const selected = session.id === selectedId;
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
                            'flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left transition-colors',
                            'min-h-11 coarse:min-h-11',
                            selected ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'hover:bg-sidebar-accent/60',
                          )}
                        >
                          <span className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 truncate text-ui-md font-medium">
                              {titleFor(session)}
                            </span>
                            {attention > 0 ? (
                              <Badge
                                variant="warning-subtle"
                                className="shrink-0"
                                data-pending-attention={attention}
                                title={`${attention} attention request${attention === 1 ? '' : 's'} waiting`}
                              >
                                {attention} waiting
                              </Badge>
                            ) : null}
                          </span>
                          <span className="flex items-center gap-1.5">
                            <Badge variant={stateVariant(session.state)} className="shrink-0">
                              {sessionStateLabel(session.state)}
                            </Badge>
                            <span className="min-w-0 flex-1 truncate text-ui-2xs text-muted-foreground">
                              {session.adapterId}
                            </span>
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
    </div>
  );
}

/** Compact-mode drawer chrome for the sidebar. */
export function SidebarDrawerClose({ onClose }: { onClose: () => void }) {
  return (
    <Button type="button" variant="ghost" size="icon" aria-label="Close conversations" onClick={onClose}>
      <X size={16} aria-hidden="true" />
    </Button>
  );
}

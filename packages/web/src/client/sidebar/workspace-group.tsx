import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, DotsThree, FolderSimple, GitBranch, PencilSimple, Plus } from '@phosphor-icons/react';
import { DisplayTarget } from '../display/adapter.tsx';
import { hasDraggedSessionType } from './session-drag.ts';
import { SessionRowItem } from './session-row.tsx';
import { useSidebarActions } from './sidebar-context.tsx';
import { useSessionDropTarget } from './use-session-drop.ts';
import type { WorkspaceGroup } from './workspace-grouping.ts';
import type { WorkspaceTone } from './workspace-tone.ts';

interface WorkspaceGroupSectionProps {
  readonly group: WorkspaceGroup;
  readonly tone: WorkspaceTone;
  readonly view: 'active' | 'archived';
  readonly selectedId: string | null;
  readonly openPaneIds?: ReadonlySet<string> | undefined;
  readonly attentionBySession: ReadonlyMap<string, number>;
}

export function WorkspaceGroupSection({
  group,
  tone,
  view,
  selectedId,
  openPaneIds,
  attentionBySession,
}: WorkspaceGroupSectionProps) {
  const {
    draggingSession,
    onCreateInWorkspace,
    onEditWorkspace,
    onCreateWorktree,
    onMoveSessionToWorkspace,
  } = useSidebarActions();

  const ws = group.workspace;
  const visibleSessions = group.allSessions;
  const latestSessionCwd = visibleSessions[0]?.cwd ?? '';

  const { dropActive: isDropTarget, dropProps } = useSessionDropTarget(
    (payload) => {
      if (payload.sourceWorkspaceId !== ws.id) {
        onMoveSessionToWorkspace?.(payload.sessionId, ws.id);
      }
    },
    {
      canAccept: (dataTransfer) => {
        if (onMoveSessionToWorkspace === undefined) return false;
        if (draggingSession != null) return draggingSession.sourceWorkspaceId !== ws.id;
        return hasDraggedSessionType(dataTransfer);
      },
      fallbackPayload: draggingSession,
    },
  );

  const isDropAvailable = draggingSession != null && draggingSession.sourceWorkspaceId !== ws.id;

  return (
    <Collapsible
      defaultOpen={true}
      data-workspace-id={ws.id}
      data-drop-target={isDropTarget ? 'true' : undefined}
      {...dropProps}
      className={cn(
        'group/ws mb-3 transition-colors last:mb-0',
        isDropTarget ? 'rounded-lg bg-sidebar-accent/45 ring-2 ring-primary/60' : '',
        isDropAvailable && !isDropTarget ? 'rounded-lg ring-1 ring-dashed ring-border' : '',
      )}
    >
      <div className="flex items-center justify-between gap-1 px-1.5 py-1 select-none">
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-0.5 text-left text-ui-xs font-medium text-muted-foreground transition-colors hover:text-foreground [&[data-state=open]>svg:first-child]:rotate-90">
          <CaretRight
            size={11}
            className="shrink-0 text-muted-foreground/70 transition-transform"
            aria-hidden="true"
          />
          <FolderSimple
            size={13}
            style={{ color: tone.accent }}
            className="shrink-0 opacity-85"
            aria-hidden="true"
          />
          <DisplayTarget
            input={{
              id: `ws:${ws.id}`,
              domain: 'sidebar.workspace',
              kind: 'workspace',
              surface: 'sidebar',
              payload: { workspace: ws, count: group.totalCount },
              context: { workspace: ws, compact: true },
            }}
            compact
            fallback={<span className="min-w-0 truncate">{ws.name}</span>}
          />
        </CollapsibleTrigger>

        <div className="flex shrink-0 items-center gap-0.5">
          {isDropTarget ? (
            <span className="rounded bg-primary/15 px-1.5 py-0.5 text-ui-2xs font-medium text-primary">
              Drop here
            </span>
          ) : (
            <span className="px-1 text-ui-2xs text-muted-foreground/75 tabular-nums group-hover/ws:hidden">
              {group.totalCount}
            </span>
          )}

          {onCreateInWorkspace === undefined || view !== 'active' ? null : (
            <IconButton
              label={`New chat in ${ws.name}`}
              size="icon-sm"
              onClick={() => onCreateInWorkspace(latestSessionCwd, ws.id)}
              className="size-6 text-muted-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover/ws:opacity-100 focus-visible:opacity-100 hover:bg-sidebar-accent hover:text-foreground"
            >
              <Plus size={12} aria-hidden="true" />
            </IconButton>
          )}

          {onEditWorkspace !== undefined || (onCreateWorktree !== undefined && latestSessionCwd !== '') ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Workspace menu for ${ws.name}`}
                  className="size-6 text-muted-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover/ws:opacity-100 focus-visible:opacity-100 hover:bg-sidebar-accent hover:text-foreground"
                >
                  <DotsThree size={14} aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel className="truncate text-ui-xs">{ws.name}</DropdownMenuLabel>

                {onCreateWorktree !== undefined && latestSessionCwd !== '' ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onCreateWorktree(ws)}>
                      <GitBranch size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>New branch worktree…</span>
                    </DropdownMenuItem>
                  </>
                ) : null}

                {onEditWorkspace !== undefined ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onEditWorkspace(ws)}>
                      <PencilSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>Edit workspace…</span>
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      <CollapsibleContent className="mt-0.5 space-y-0.5 pl-1">
        {visibleSessions.length > 0 ? (
          <ul className="space-y-0.5">
            {visibleSessions.map((session) => (
              <SessionRowItem
                key={session.id}
                session={session}
                workspace={ws}
                attentionCount={attentionBySession.get(session.id) ?? 0}
                selected={session.id === selectedId}
                inOpenPane={openPaneIds?.has(session.id)}
                showSubBadge={group.hasMultipleFolders}
              />
            ))}
          </ul>
        ) : (
          <div className="px-2 py-1.5 text-center text-ui-2xs text-muted-foreground/75">
            No conversations yet
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

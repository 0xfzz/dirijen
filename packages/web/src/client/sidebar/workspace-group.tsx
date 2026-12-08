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
import { CaretRight, DotsThree, GitBranch, PencilSimple, Plus } from '@phosphor-icons/react';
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
      style={{ backgroundColor: tone.bg, borderColor: tone.border }}
      className={cn(
        'group/ws mb-2.5 rounded-xl border p-1.5 transition-all last:mb-0',
        isDropTarget ? 'ring-2 ring-primary/70 ring-offset-1 ring-offset-sidebar' : '',
        isDropAvailable && !isDropTarget ? 'border-dashed' : '',
      )}
    >
      <div className="flex items-center justify-between gap-1 px-1 py-0.5">
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left text-ui-xs font-semibold tracking-tight text-foreground transition-colors [&[data-state=open]>svg:first-child]:rotate-90">
          <CaretRight
            size={10}
            weight="bold"
            className="shrink-0 text-muted-foreground transition-transform"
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
            <span className="px-1 font-mono text-ui-2xs text-muted-foreground">{group.totalCount}</span>
          )}

          {onCreateInWorkspace === undefined || view !== 'active' ? null : (
            <IconButton
              label={`New chat in ${ws.name}`}
              size="icon-sm"
              onClick={() => onCreateInWorkspace(latestSessionCwd, ws.id)}
              className="size-5 text-muted-foreground touch-or-compact:size-6 hover:bg-black/5 hover:text-foreground dark:hover:bg-white/5"
            >
              <Plus size={11} weight="bold" aria-hidden="true" />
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
                  className="size-5 text-muted-foreground touch-or-compact:size-6 hover:bg-black/5 hover:text-foreground dark:hover:bg-white/5"
                >
                  <DotsThree size={13} weight="bold" aria-hidden="true" />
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

      <CollapsibleContent className="mt-1 space-y-1.5">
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
                tone={tone}
              />
            ))}
          </ul>
        ) : (
          <div className="rounded-lg border border-dashed border-border/70 bg-background/50 px-2.5 py-2 text-center text-ui-xs text-muted-foreground">
            No conversations yet
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

import { MAX_WORKSPACE_PANE_SESSIONS, type Session, type Workspace } from '@dirijen/web-sdk';
import {
  ActionMenuItems,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  StatusBadge,
} from '@dirijen/web-sdk/ui';
import { folderName, formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  Columns,
  DotsThreeVertical,
  FolderSimple,
  Folders,
  PencilSimple,
  Plus,
  Trash,
} from '@phosphor-icons/react';
import { DisplayTarget } from '../display/adapter.tsx';
import { writeDraggedSession } from './session-drag.ts';
import { sessionListTitle, sessionStateLabel } from './session-title.ts';
import { useSidebarActions } from './sidebar-context.tsx';
import type { WorkspaceTone } from './workspace-tone.ts';

interface SessionRowItemProps {
  readonly session: Session;
  readonly workspace: Workspace;
  readonly attentionCount: number;
  readonly selected: boolean;
  readonly inOpenPane?: boolean | undefined;
  readonly showSubBadge: boolean;
  readonly tone: WorkspaceTone;
}

export function SessionRowItem({
  session,
  workspace,
  attentionCount,
  selected,
  inOpenPane = false,
  showSubBadge,
  tone,
}: SessionRowItemProps) {
  const {
    workspaces,
    panes,
    draggingSession,
    onSelect,
    onOpenInPane,
    onAssignSessionToPane,
    onCreatePane,
    onNavigated,
    onRenameSession,
    onArchiveSession,
    onDeleteSession,
    onMoveSessionToWorkspace,
    onSessionDragStart,
    onSessionDragEnd,
  } = useSidebarActions();

  const isDragging = draggingSession?.sessionId === session.id;
  const showStateWord = session.state !== 'idle';
  const title = sessionListTitle(session);
  const time = formatRelativeTime(session.updatedAt ?? session.createdAt);
  const subLabel = folderName(session.cwd);
  const otherWorkspaces =
    onMoveSessionToWorkspace === undefined
      ? []
      : workspaces.filter((candidate) => candidate.id !== workspace.id);
  const canDrag = onMoveSessionToWorkspace !== undefined;
  const canGroupToPane = onAssignSessionToPane !== undefined || onCreatePane !== undefined;
  const hasMenu =
    onOpenInPane !== undefined ||
    canGroupToPane ||
    onRenameSession !== undefined ||
    otherWorkspaces.length > 0 ||
    onArchiveSession !== undefined ||
    onDeleteSession !== undefined;

  return (
    <li
      data-session-id={session.id}
      className={cn('group/row relative transition-opacity', isDragging ? 'opacity-45' : '')}
    >
      <DisplayTarget
        input={{
          id: `session:${session.id}`,
          domain: 'sidebar.session',
          kind: session.state,
          surface: 'sidebar',
          payload: { session, workspace, attentionCount },
          context: { session, workspace, compact: true },
        }}
        compact
        fallback={
          <>
            <Button
              type="button"
              variant="ghost"
              aria-current={selected ? 'true' : undefined}
              draggable={canDrag}
              onDragStart={
                canDrag
                  ? (event) => {
                      const payload = { sessionId: session.id, sourceWorkspaceId: workspace.id };
                      writeDraggedSession(event.dataTransfer, payload);
                      onSessionDragStart(payload);
                    }
                  : undefined
              }
              onDragEnd={
                canDrag
                  ? () => {
                      onSessionDragEnd();
                    }
                  : undefined
              }
              onClick={(event) => {
                if ((event.metaKey || event.ctrlKey || event.altKey) && onOpenInPane !== undefined) {
                  event.preventDefault();
                  onOpenInPane(session.id);
                  onNavigated?.();
                  return;
                }
                onSelect(session.id);
                onNavigated?.();
              }}
              style={
                selected
                  ? {
                      backgroundColor: tone.active,
                      boxShadow: `inset 0 0 0 1px ${tone.border}`,
                    }
                  : undefined
              }
              className={cn(
                'h-auto min-h-9 w-full flex-col items-stretch justify-start gap-0.5 rounded-md px-2 py-1.5 text-left font-normal whitespace-normal',
                canDrag ? 'active:cursor-grabbing' : '',
                hasMenu ? 'pr-8 touch-or-compact:pr-9' : '',
                selected
                  ? 'text-foreground hover:brightness-98 dark:hover:brightness-105'
                  : 'text-foreground/90 hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.045]',
              )}
            >
              <span className="flex w-full items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-ui-sm font-medium">{title}</span>
                {inOpenPane && !selected ? (
                  <span
                    title="Open in split pane"
                    className="inline-flex shrink-0 items-center text-muted-foreground"
                  >
                    <Columns size={11} aria-hidden="true" />
                  </span>
                ) : null}
                {attentionCount > 0 ? (
                  <StatusBadge
                    tone="warning"
                    pulse
                    data-pending-attention={attentionCount}
                    title={`${attentionCount} attention request${attentionCount === 1 ? '' : 's'} waiting`}
                  >
                    {`${attentionCount} waiting`}
                  </StatusBadge>
                ) : null}
              </span>
              <span className="flex w-full items-center gap-1.5 text-ui-2xs text-muted-foreground">
                {showStateWord ? (
                  <>
                    <span>{sessionStateLabel(session.state)}</span>
                    <span aria-hidden="true">·</span>
                  </>
                ) : null}
                <span className="truncate">{session.adapterId}</span>
                {showSubBadge && subLabel !== '' ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      className="inline-flex min-w-0 flex-1 items-center gap-1 truncate font-mono text-ui-2xs"
                      title={session.cwd}
                    >
                      <FolderSimple size={10} className="shrink-0" aria-hidden="true" />
                      <span className="truncate">{subLabel}</span>
                    </span>
                  </>
                ) : (
                  <span className="min-w-0 flex-1" />
                )}
                {time !== '' ? <span className="shrink-0 font-mono">{time}</span> : null}
              </span>
            </Button>

            {hasMenu ? (
              <div
                className={cn(
                  'absolute top-1.5 right-1 opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover/row:opacity-100 focus-within:opacity-100',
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
                      className="size-6 text-muted-foreground touch-or-compact:size-7 hover:text-foreground"
                    >
                      <DotsThreeVertical size={15} weight="bold" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    {onOpenInPane === undefined ? null : (
                      <DropdownMenuItem
                        onSelect={() => {
                          onOpenInPane(session.id);
                          onNavigated?.();
                        }}
                      >
                        <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span>Open in split pane</span>
                      </DropdownMenuItem>
                    )}
                    {onOpenInPane !== undefined || canGroupToPane ? <DropdownMenuSeparator /> : null}
                    {onRenameSession === undefined ? null : (
                      <DropdownMenuItem onSelect={() => onRenameSession(session)}>
                        <PencilSimple
                          size={14}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span>Rename…</span>
                      </DropdownMenuItem>
                    )}
                    {otherWorkspaces.length > 0 && onMoveSessionToWorkspace !== undefined ? (
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                          <Folders size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span>Move to…</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuPortal>
                          <DropdownMenuSubContent className="max-h-60 w-48 overflow-y-auto">
                            {otherWorkspaces.map((target) => (
                              <DropdownMenuItem
                                key={target.id}
                                onSelect={() => onMoveSessionToWorkspace(session.id, target.id)}
                              >
                                <FolderSimple
                                  size={13}
                                  className="shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                />
                                <span className="truncate">{target.name}</span>
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuSubContent>
                        </DropdownMenuPortal>
                      </DropdownMenuSub>
                    ) : null}
                    {canGroupToPane ? (
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                          <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span>Add to pane…</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuPortal>
                          <DropdownMenuSubContent className="max-h-60 w-52 overflow-y-auto">
                            {onCreatePane === undefined ? null : (
                              <DropdownMenuItem onSelect={() => onCreatePane(session)}>
                                <Plus
                                  size={13}
                                  className="shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                />
                                <span>New pane…</span>
                              </DropdownMenuItem>
                            )}
                            {panes.length > 0 && onCreatePane !== undefined ? (
                              <DropdownMenuSeparator />
                            ) : null}
                            {onAssignSessionToPane === undefined
                              ? null
                              : panes.map((pane) => {
                                  const alreadyIn = pane.sessionIds.includes(session.id);
                                  const full = pane.sessionIds.length >= MAX_WORKSPACE_PANE_SESSIONS;
                                  return (
                                    <DropdownMenuItem
                                      key={pane.id}
                                      disabled={alreadyIn || full}
                                      onSelect={() => {
                                        if (!alreadyIn && !full) onAssignSessionToPane(session.id, pane.id);
                                      }}
                                    >
                                      <Columns
                                        size={13}
                                        className="shrink-0 text-muted-foreground"
                                        aria-hidden="true"
                                      />
                                      <span className="min-w-0 flex-1 truncate">{pane.name}</span>
                                      <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground tabular-nums">
                                        {`${pane.sessionIds.length}/${MAX_WORKSPACE_PANE_SESSIONS}`}
                                      </span>
                                    </DropdownMenuItem>
                                  );
                                })}
                          </DropdownMenuSubContent>
                        </DropdownMenuPortal>
                      </DropdownMenuSub>
                    ) : null}
                    {onArchiveSession === undefined ? null : (
                      <>
                        {!canGroupToPane &&
                        otherWorkspaces.length === 0 &&
                        onRenameSession === undefined ? null : (
                          <DropdownMenuSeparator />
                        )}
                        <DropdownMenuItem onSelect={() => onArchiveSession(session)}>
                          <span>{session.archived === true ? 'Restore' : 'Archive'}</span>
                        </DropdownMenuItem>
                      </>
                    )}
                    {onDeleteSession === undefined ? null : (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => onDeleteSession(session)}>
                          <Trash size={14} className="shrink-0" aria-hidden="true" />
                          <span>Delete…</span>
                        </DropdownMenuItem>
                      </>
                    )}
                    <ActionMenuItems
                      location="session.item.menu"
                      scope={{
                        workspaceId: session.workspaceId,
                        sessionId: session.id,
                        surface: 'sidebar.session',
                      }}
                    />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ) : null}
          </>
        }
      />
    </li>
  );
}

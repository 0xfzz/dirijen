import { MAX_WORKSPACE_PANE_SESSIONS, type Session, type Workspace } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  ActionMenuItems,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Slot,
  StatusBadge,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { folderName, formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  At,
  CircleNotch,
  Columns,
  DotsThreeVertical,
  FolderSimple,
  Folders,
  GitBranch,
  PencilSimple,
  Plus,
  Trash,
  UserSwitch,
  WarningCircle,
  WarningOctagon,
} from '@phosphor-icons/react';
import type { SessionCoordinationMeta } from '../coordination/use-coordination-lineage.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { mentionSessionInActiveComposer, requestComposerMention } from '../lib/composer-mention.ts';
import { HarnessGlyph, useHarnessMeta } from '../lib/harness-meta.tsx';
import { writeDraggedSession } from './session-drag.ts';
import { sessionKnownTitle, sessionListTitle, sessionStateLabel } from './session-title.ts';
import { useSidebarActions } from './sidebar-context.tsx';

interface SessionRowItemProps {
  readonly session: Session;
  readonly workspace: Workspace;
  readonly attentionCount: number;
  readonly selected: boolean;
  readonly inOpenPane?: boolean | undefined;
  readonly showSubBadge: boolean;
  readonly coordinationMeta?: SessionCoordinationMeta | undefined;
}

function SessionLiveState({
  state,
  attentionCount,
}: {
  readonly state: Session['state'];
  readonly attentionCount: number;
}) {
  if (attentionCount > 0) {
    return (
      <StatusBadge
        tone="warning"
        pulse
        className="tabular-nums"
        data-pending-attention={attentionCount}
        title={`${attentionCount} attention request${attentionCount === 1 ? '' : 's'} waiting`}
      >
        {`${attentionCount}`}
      </StatusBadge>
    );
  }
  if (state === 'working' || state === 'starting') {
    return (
      <span title={sessionStateLabel(state)} className="inline-flex shrink-0 items-center text-info">
        <CircleNotch size={13} className="animate-spin" aria-hidden="true" />
      </span>
    );
  }
  if (state === 'blocked') {
    return (
      <span title={sessionStateLabel(state)} className="inline-flex shrink-0 items-center text-warning">
        <WarningCircle size={13} aria-hidden="true" />
      </span>
    );
  }
  if (state === 'errored') {
    return (
      <span title={sessionStateLabel(state)} className="inline-flex shrink-0 items-center text-destructive">
        <WarningOctagon size={13} aria-hidden="true" />
      </span>
    );
  }
  return null;
}

export function SessionRowItem({
  session,
  workspace,
  attentionCount,
  selected,
  inOpenPane = false,
  showSubBadge,
  coordinationMeta,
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

  const compact = useCompactViewport();
  const harness = useHarnessMeta(session.adapterId);
  const isDragging = draggingSession?.sessionId === session.id;
  const showStateWord = session.state !== 'idle';
  const title = sessionListTitle(session);
  const time = formatRelativeTime(session.updatedAt ?? session.createdAt);
  const subLabel = folderName(session.cwd);
  const tooltipSummary = [
    title,
    harness.label,
    showStateWord ? sessionStateLabel(session.state) : null,
    session.cwd.trim() !== '' ? session.cwd : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
  const otherWorkspaces =
    onMoveSessionToWorkspace === undefined
      ? []
      : workspaces.filter((candidate) => candidate.id !== workspace.id);
  const canDrag = onMoveSessionToWorkspace !== undefined;
  const canGroupToPane = onAssignSessionToPane !== undefined || onCreatePane !== undefined;
  const hasMenu = true;

  return (
    <li
      data-session-id={session.id}
      className={cn('group/row relative transition-opacity', isDragging ? 'opacity-45' : '')}
    >
      {/* Plugins draw on the row through this slot instead of scraping the DOM:
          the row owns its layout, the plugin owns only its overlay. */}
      <Slot
        id="sidebar.session.overlay"
        context={{ session, workspace }}
        className="pointer-events-none absolute inset-0 z-20 overflow-hidden rounded-md"
      />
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
          <div
            className={cn(
              'relative flex items-center rounded-md transition-colors duration-(--duration-fast)',
              selected ? 'bg-sidebar-accent text-foreground' : 'hover:bg-sidebar-accent/50',
            )}
          >
            <Button
              type="button"
              variant="ghost"
              data-ui="sidebar-session-row"
              title={tooltipSummary}
              aria-current={selected ? 'true' : undefined}
              draggable={canDrag}
              onDragStart={
                canDrag
                  ? (event) => {
                      const knownTitle = sessionKnownTitle(session);
                      const payload = {
                        sessionId: session.id,
                        sourceWorkspaceId: workspace.id,
                        adapterId: session.adapterId,
                        ...(knownTitle !== undefined ? { title: knownTitle } : {}),
                      };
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
              className={cn(
                'h-auto min-h-8 min-w-0 flex-1 flex-col items-stretch justify-center gap-0.5 rounded-md bg-transparent py-1 pr-1 pl-2 text-left font-normal whitespace-normal hover:bg-transparent touch-or-compact:min-h-11',
                canDrag ? 'active:cursor-grabbing' : '',
                selected ? 'text-foreground' : 'text-foreground/85 hover:text-foreground',
              )}
            >
              <span className="flex w-full items-center gap-2">
                <HarnessGlyph
                  adapterId={session.adapterId}
                  size={14}
                  className={cn('shrink-0', selected ? 'text-foreground' : 'text-muted-foreground/80')}
                />
                <span className={cn('min-w-0 flex-1 truncate text-ui-sm', selected ? 'font-medium' : '')}>
                  {title}
                </span>
                <SessionLiveState state={session.state} attentionCount={attentionCount} />
                {inOpenPane && !selected ? (
                  <span
                    title="Open in split pane"
                    className="inline-flex shrink-0 items-center text-muted-foreground/80"
                  >
                    <Columns size={12} aria-hidden="true" />
                  </span>
                ) : null}
              </span>
              {coordinationMeta !== undefined && coordinationMeta.participant.role !== 'coordinator' ? (
                <span className="flex w-full min-w-0 items-center gap-1 pl-5.5 text-ui-2xs text-muted-foreground">
                  {coordinationMeta.participant.workspace !== undefined ? (
                    <GitBranch size={11} className="shrink-0 opacity-75" aria-label="Isolated worktree" />
                  ) : null}
                  <span className="truncate">{coordinationMeta.participant.role}</span>
                  {coordinationMeta.pendingAsks > 0 ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-warning">
                      <StatusDot tone="warning" size="xs" />
                      <span className="tabular-nums">{`${coordinationMeta.pendingAsks} ask`}</span>
                    </span>
                  ) : null}
                </span>
              ) : showSubBadge && subLabel !== '' ? (
                <span className="flex w-full items-center gap-1 pl-5.5 text-ui-2xs text-muted-foreground">
                  <FolderSimple size={11} className="shrink-0 opacity-75" aria-hidden="true" />
                  <span className="truncate">{subLabel}</span>
                </span>
              ) : null}
            </Button>

            {time !== '' || hasMenu ? (
              <div className="relative mr-1 flex h-6 min-w-fit shrink-0 items-center justify-end touch-or-compact:h-9 touch-or-compact:min-w-9">
                {time !== '' ? (
                  <span
                    className={cn(
                      'pointer-events-none px-1 whitespace-nowrap text-ui-2xs text-muted-foreground tabular-nums transition-opacity',
                      hasMenu
                        ? 'touch-or-compact:hidden group-hover/row:opacity-0 group-focus-within/row:opacity-0'
                        : '',
                    )}
                  >
                    {time}
                  </span>
                ) : null}
                {hasMenu ? (
                  <div className="absolute right-0 opacity-0 transition-opacity touch-or-compact:static touch-or-compact:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Actions for ${title}`}
                          className="size-6 text-muted-foreground touch-or-compact:size-9 hover:bg-sidebar-accent hover:text-foreground"
                        >
                          <DotsThreeVertical size={14} aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        <DropdownMenuItem
                          data-ui="session-mention-in-active"
                          onSelect={() => {
                            mentionSessionInActiveComposer(session, sessionKnownTitle(session));
                            onNavigated?.();
                          }}
                        >
                          <At size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span>Mention in active session</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          data-ui="session-delegate-to-active"
                          onSelect={() => {
                            const delegateTitle = sessionKnownTitle(session);
                            requestComposerMention('agent-session', {
                              sessionId: session.id,
                              ...(delegateTitle !== undefined ? { label: delegateTitle } : {}),
                            });
                            onNavigated?.();
                          }}
                        >
                          <UserSwitch
                            size={14}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span>Delegate to this session…</span>
                        </DropdownMenuItem>
                        {onOpenInPane === undefined ? null : (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onSelect={() => {
                                onOpenInPane(session.id);
                                onNavigated?.();
                              }}
                            >
                              <Columns
                                size={14}
                                className="shrink-0 text-muted-foreground"
                                aria-hidden="true"
                              />
                              <span>Open in split pane</span>
                            </DropdownMenuItem>
                          </>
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
                          compact ? (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuLabel className="text-ui-2xs text-muted-foreground">
                                Move to…
                              </DropdownMenuLabel>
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
                            </>
                          ) : (
                            <DropdownMenuSub>
                              <DropdownMenuSubTrigger>
                                <Folders
                                  size={14}
                                  className="shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                />
                                <span>Move to…</span>
                              </DropdownMenuSubTrigger>
                              <DropdownMenuPortal>
                                <DropdownMenuSubContent className="w-48 overflow-y-auto">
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
                          )
                        ) : null}
                        {canGroupToPane ? (
                          compact ? (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuLabel className="text-ui-2xs text-muted-foreground">
                                Add to pane…
                              </DropdownMenuLabel>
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
                            </>
                          ) : (
                            <DropdownMenuSub>
                              <DropdownMenuSubTrigger>
                                <Columns
                                  size={14}
                                  className="shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                />
                                <span>Add to pane…</span>
                              </DropdownMenuSubTrigger>
                              <DropdownMenuPortal>
                                <DropdownMenuSubContent className="w-52 overflow-y-auto">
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
                                              if (!alreadyIn && !full)
                                                onAssignSessionToPane(session.id, pane.id);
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
                          )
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
              </div>
            ) : null}
          </div>
        }
      />
    </li>
  );
}

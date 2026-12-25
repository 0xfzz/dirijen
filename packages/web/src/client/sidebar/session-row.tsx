import type { Pane, Session, Workspace } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Button, IconButton, Slot, StatusBadge, StatusDot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CircleNotch,
  Columns,
  FolderSimple,
  GitBranch,
  WarningCircle,
  WarningOctagon,
  X,
} from '@phosphor-icons/react';
import type { SessionCoordinationMeta } from '../coordination/use-coordination-lineage.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { HarnessGlyph, useHarnessMeta } from '../lib/harness-meta.tsx';
import { writeDraggedSession } from './session-drag.ts';
import { SessionRowMenu } from './session-row-menu.tsx';
import { buildSessionRowViewModel, sessionDragPayload } from './session-row-model.ts';
import { sessionStateLabel } from './session-title.ts';
import { useSidebarActions } from './sidebar-context.tsx';
import { useRegisterSidebarRow, useSidebarRowFocus } from './sidebar-row-focus.tsx';

interface SessionRowItemProps {
  readonly session: Session;
  readonly workspace: Workspace;
  readonly attentionCount: number;
  readonly selected: boolean;
  readonly inOpenPane?: boolean | undefined;
  readonly showSubBadge: boolean;
  readonly coordinationMeta?: SessionCoordinationMeta | undefined;
  /** Overrides the default secondary folder label (e.g. workspace name in a cross-workspace pane). */
  readonly subLabel?: string | undefined;
  /** Overrides the default "open session" click behavior (e.g. focus a session inside a pane). */
  readonly onActivate?: (() => void) | undefined;
  /** Adds pane-specific removal actions when this row is rendered inside a pane tree. */
  readonly paneMembership?: { readonly pane: Pane; readonly onRemove: () => void } | undefined;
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
  subLabel: subLabelOverride,
  onActivate,
  paneMembership,
}: SessionRowItemProps) {
  const {
    workspaces,
    draggingSession,
    onSelect,
    onOpenInPane,
    onAssignSessionToPane,
    onCreatePane,
    onNavigated,
    onMoveSessionToWorkspace,
    onSessionDragStart,
    onSessionDragEnd,
  } = useSidebarActions();

  const compact = useCompactViewport();
  const harness = useHarnessMeta(session.adapterId);
  const registerRow = useRegisterSidebarRow();
  const { focusEdge, focusStep } = useSidebarRowFocus();
  const model = buildSessionRowViewModel({
    session,
    workspace,
    harnessLabel: harness.label,
    workspaces,
    subLabelOverride,
    canMove: onMoveSessionToWorkspace !== undefined,
    canAssignToPane: onAssignSessionToPane !== undefined,
    canCreatePane: onCreatePane !== undefined,
  });
  const isDragging = draggingSession?.sessionId === session.id;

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
              ref={registerRow}
              type="button"
              variant="ghost"
              data-ui="sidebar-session-row"
              title={model.tooltipSummary}
              aria-current={selected ? 'true' : undefined}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  if (focusStep(event.currentTarget, 1)) event.preventDefault();
                } else if (event.key === 'ArrowUp') {
                  if (focusStep(event.currentTarget, -1)) event.preventDefault();
                } else if (event.key === 'Home') {
                  if (focusEdge('first')) event.preventDefault();
                } else if (event.key === 'End') {
                  if (focusEdge('last')) event.preventDefault();
                }
              }}
              draggable={model.canDrag}
              onDragStart={
                model.canDrag
                  ? (event) => {
                      const payload = sessionDragPayload(session, workspace);
                      writeDraggedSession(event.dataTransfer, payload);
                      onSessionDragStart(payload);
                    }
                  : undefined
              }
              onDragEnd={
                model.canDrag
                  ? () => {
                      onSessionDragEnd();
                    }
                  : undefined
              }
              onClick={(event) => {
                if (
                  onActivate === undefined &&
                  (event.metaKey || event.ctrlKey || event.altKey) &&
                  onOpenInPane !== undefined
                ) {
                  event.preventDefault();
                  onOpenInPane(session.id);
                  onNavigated?.();
                  return;
                }
                if (onActivate !== undefined) {
                  onActivate();
                } else {
                  onSelect(session.id);
                }
                onNavigated?.();
              }}
              className={cn(
                'h-auto min-h-8 min-w-0 flex-1 flex-col items-stretch justify-center gap-0.5 rounded-md bg-transparent py-1 pr-1 pl-2 text-left font-normal whitespace-normal hover:bg-transparent touch-or-compact:min-h-11',
                model.canDrag ? 'active:cursor-grabbing' : '',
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
                  {model.title}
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
                <span className="flex w-full min-w-0 items-center gap-1 pl-5.5 text-ui-xs text-muted-foreground">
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
              ) : showSubBadge && model.subLabel !== '' ? (
                <span className="flex w-full items-center gap-1 pl-5.5 text-ui-xs text-muted-foreground">
                  <FolderSimple size={11} className="shrink-0 opacity-75" aria-hidden="true" />
                  <span className="truncate">{model.subLabel}</span>
                </span>
              ) : null}
            </Button>

            <div
              className={cn(
                'relative mr-1 flex h-6 shrink-0 items-center justify-end touch-or-compact:h-9 touch-or-compact:min-w-9',
                paneMembership !== undefined ? 'min-w-12 touch-or-compact:min-w-20' : 'min-w-fit',
              )}
            >
              {model.time !== '' ? (
                <span className="pointer-events-none px-1 whitespace-nowrap text-ui-xs text-muted-foreground tabular-nums transition-opacity touch-or-compact:hidden group-hover/row:opacity-0 group-focus-within/row:opacity-0">
                  {model.time}
                </span>
              ) : null}
              <div
                className={cn(
                  'absolute right-0 flex items-center opacity-0 transition-opacity touch-or-compact:static touch-or-compact:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100',
                  paneMembership !== undefined ? 'touch-or-compact:gap-0.5' : '',
                )}
              >
                {paneMembership === undefined ? null : (
                  <IconButton
                    label={`Remove ${model.title} from ${paneMembership.pane.name}`}
                    size="icon-sm"
                    onClick={paneMembership.onRemove}
                    className="size-6 text-muted-foreground touch-or-compact:size-9 hover:text-destructive"
                  >
                    <X size={12} aria-hidden="true" />
                  </IconButton>
                )}
                <SessionRowMenu
                  session={session}
                  compact={compact}
                  title={model.title}
                  otherWorkspaces={model.otherWorkspaces}
                  canGroupToPane={model.canGroupToPane}
                  paneMembership={paneMembership}
                />
              </div>
            </div>
          </div>
        }
      />
    </li>
  );
}

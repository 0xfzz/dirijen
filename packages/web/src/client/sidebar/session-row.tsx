import type { Pane, Session, Workspace } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Button, defineSurface, IconButton, Slot, StatusDot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowDownRight, ArrowUpRight, Columns, FolderSimple, GitBranch, X } from '@phosphor-icons/react';
import { lazy, Suspense } from 'react';
import type { SessionCoordinationMeta } from '../coordination/use-coordination-lineage.ts';
import { highlightDelegationPartners, useSessionDelegationMark } from '../delegation/use-delegations.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { HarnessGlyph, useHarnessMeta } from '../lib/harness-meta.tsx';
import { writeDraggedSession } from './session-drag.ts';
import { SessionLiveState } from './session-live-state.tsx';
import { SessionRowMenu } from './session-row-menu.tsx';
import { buildSessionRowViewModel, delegationRowLabels, sessionDragPayload } from './session-row-model.ts';
import { useSidebarActions } from './sidebar-context.tsx';
import { useRegisterSidebarRow, useSidebarRowFocus } from './sidebar-row-focus.tsx';

/** Phone row body (15.3) loads on first use so the eager bundle carries no phone-only markup. */
const CompactRowBody = lazy(() =>
  import('./compact-session-row-body.tsx').then((module) => ({ default: module.CompactRowBody })),
);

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

/** Row surface: selection wins over the attention tint, which wins over hover. */
function rowSurfaceClass(selected: boolean, attentionCount: number): string {
  if (selected) return 'bg-sidebar-accent text-foreground';
  if (attentionCount > 0) return 'bg-warning-soft hover:bg-warning-soft/80';
  return 'hover:bg-sidebar-accent/55';
}

/** Compact rows put the activity time top right, beside the state glyph. */
function CompactRowTime({ time }: { readonly time: string }) {
  if (time === '') return null;
  return (
    <span className="hidden shrink-0 whitespace-nowrap text-ui-xs text-muted-foreground tabular-nums touch-or-compact:inline">
      {time}
    </span>
  );
}

function DesktopSessionRowBody({
  session,
  title,
  time,
  selected,
  attentionCount,
  inOpenPane,
  showSubBadge,
  subLabel,
  coordinationMeta,
  delegation,
}: {
  readonly session: Session;
  readonly title: string;
  readonly time: string;
  readonly selected: boolean;
  readonly attentionCount: number;
  readonly inOpenPane: boolean;
  readonly showSubBadge: boolean;
  readonly subLabel: string;
  readonly coordinationMeta: SessionCoordinationMeta | undefined;
  readonly delegation: DelegationRowLabels;
}) {
  const delegated = delegation.sent !== null || delegation.from !== null;
  const showFolder = showSubBadge && subLabel !== '';
  return (
    <>
      <span className="flex w-full items-center gap-2">
        <HarnessGlyph
          adapterId={session.adapterId}
          size={14}
          className={cn('shrink-0', selected ? 'text-foreground' : 'text-muted-foreground/80')}
        />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-ui-sm',
            selected ? 'font-medium' : attentionCount > 0 ? 'font-semibold' : '',
          )}
        >
          {title}
        </span>
        {attentionCount > 0 ? null : <SessionLiveState state={session.state} attentionCount={0} />}
        <CompactRowTime time={time} />
        {inOpenPane && !selected ? (
          <span
            title="Open in split pane"
            className="inline-flex shrink-0 items-center text-muted-foreground/80"
          >
            <Columns size={12} aria-hidden="true" />
          </span>
        ) : null}
      </span>
      {/* The waiting badge takes the second line so it never competes with the title for width. */}
      {attentionCount > 0 ? (
        <span className="flex w-full min-w-0 items-center pl-5.5">
          <SessionLiveState state={session.state} attentionCount={attentionCount} />
        </span>
      ) : null}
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
      ) : showFolder ? (
        <span className="flex w-full items-center gap-1 pl-5.5 type-identifier text-muted-foreground">
          <FolderSimple size={11} className="shrink-0 opacity-75" aria-hidden="true" />
          <span className="truncate">{subLabel}</span>
        </span>
      ) : null}
      {delegated ? <DelegationRowMark delegation={delegation} /> : null}
    </>
  );
}

type DelegationRowLabels = ReturnType<typeof delegationRowLabels>;

/** A pending delegation, said in words beside its direction arrow. */
function DelegationRowMark({ delegation }: { readonly delegation: DelegationRowLabels }) {
  return (
    <span
      data-ui="session-delegation-mark"
      className="flex w-full min-w-0 items-center gap-2 pl-5.5 text-ui-xs text-info"
    >
      {delegation.sent === null ? null : (
        <span className="flex shrink-0 items-center gap-1">
          <ArrowUpRight size={11} aria-hidden="true" />
          {delegation.sent}
        </span>
      )}
      {delegation.from === null ? null : (
        <span className="flex min-w-0 items-center gap-1">
          <ArrowDownRight size={11} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{delegation.from}</span>
        </span>
      )}
    </span>
  );
}

function SessionRowTrailing({
  session,
  compact,
  model,
  paneMembership,
}: {
  readonly session: Session;
  readonly compact: boolean;
  readonly model: ReturnType<typeof buildSessionRowViewModel>;
  readonly paneMembership: SessionRowItemProps['paneMembership'];
}) {
  return (
    <div
      className={cn(
        'relative mr-1 flex h-6 shrink-0 items-center justify-end touch-or-compact:h-9 touch-or-compact:min-w-9',
        paneMembership !== undefined ? 'min-w-12 touch-or-compact:min-w-22' : 'min-w-fit',
      )}
    >
      {model.time !== '' ? (
        <span className="pointer-events-none px-1 whitespace-nowrap text-ui-xs text-muted-foreground tabular-nums touch-or-compact:hidden">
          {model.time}
        </span>
      ) : null}
      <div
        className={cn(
          'flex items-center opacity-45 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100',
          paneMembership !== undefined ? 'touch-or-compact:gap-0.5' : '',
        )}
      >
        {paneMembership === undefined ? null : (
          <IconButton
            label={`Remove ${model.title} from ${paneMembership.pane.name}`}
            size="icon-sm"
            onClick={paneMembership.onRemove}
            className="size-6 text-muted-foreground touch-or-compact:size-11 hover:text-destructive"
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
  );
}

export const SessionRowItem = defineSurface('sidebar.sessionRow', SessionRowItemView);

function SessionRowItemView({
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
  const mark = useSessionDelegationMark(session.id);
  const delegation = delegationRowLabels(mark.badge?.sent ?? 0, mark.fromTitle);
  const partners = mark.badge?.partners;
  const outlinePartners = partners === undefined ? undefined : () => highlightDelegationPartners(partners);
  const clearPartners = partners === undefined ? undefined : () => highlightDelegationPartners([]);
  // Phone sub-line: the coordination role when the session has one, else its folder.
  const compactRole =
    coordinationMeta !== undefined && coordinationMeta.participant.role !== 'coordinator'
      ? coordinationMeta.participant.role
      : model.subLabel;
  const compactSubLine = [compactRole, delegation.sent, delegation.from]
    .filter((part) => part !== null && part !== '')
    .join(' · ');

  return (
    <li
      data-session-id={session.id}
      data-delegation-partner={mark.partnerActive ? 'true' : undefined}
      className={cn(
        'group/row relative rounded-lg transition-opacity',
        isDragging ? 'opacity-45' : '',
        mark.partnerActive ? 'outline-1 outline-info -outline-offset-1 outline-solid' : '',
      )}
      onMouseEnter={outlinePartners}
      onMouseLeave={clearPartners}
      onFocus={outlinePartners}
      onBlur={clearPartners}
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
              'relative flex items-center rounded-lg transition-colors duration-(--duration-fast)',
              rowSurfaceClass(selected, attentionCount),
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
                'h-auto min-h-8 min-w-0 flex-1 flex-col items-stretch justify-center gap-0.5 rounded-lg bg-transparent py-2 pr-1 pl-3 text-left font-normal whitespace-normal hover:bg-transparent touch-or-compact:min-h-11 max-compact:min-h-14',
                model.canDrag ? 'active:cursor-grabbing' : '',
                selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {compact ? (
                <Suspense fallback={<span aria-hidden="true" className="flex w-full min-h-10" />}>
                  <CompactRowBody
                    session={session}
                    title={model.title}
                    time={model.time}
                    selected={selected}
                    attentionCount={attentionCount}
                    inOpenPane={inOpenPane}
                    subLine={compactSubLine}
                  />
                </Suspense>
              ) : (
                <DesktopSessionRowBody
                  session={session}
                  title={model.title}
                  time={model.time}
                  selected={selected}
                  attentionCount={attentionCount}
                  inOpenPane={inOpenPane}
                  showSubBadge={showSubBadge}
                  subLabel={model.subLabel}
                  coordinationMeta={coordinationMeta}
                  delegation={delegation}
                />
              )}
            </Button>

            <SessionRowTrailing
              session={session}
              compact={compact}
              model={model}
              paneMembership={paneMembership}
            />
          </div>
        }
      />
    </li>
  );
}

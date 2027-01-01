import {
  Badge,
  Card,
  CardContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  formatRelativeTime,
  IconButton,
} from '@dirijen/web-sdk/ui';
import {
  Archive,
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowRight,
  DotsThree,
  PencilSimple,
  Robot,
  Trash,
} from '@phosphor-icons/react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { type KanbanColumnSummary, type KanbanPriority, type KanbanTask, PRIORITY_LABELS } from './shared.ts';

/** Only urgent and high priority earn a badge; normal work stays visually quiet, as in the FigCraft card. */
function PriorityBadge({ priority }: { readonly priority: KanbanPriority }) {
  if (priority !== 'high' && priority !== 'urgent') return null;
  return (
    <Badge variant={priority === 'urgent' ? 'destructive-subtle' : 'warning-subtle'} size="xs">
      {PRIORITY_LABELS[priority]}
    </Badge>
  );
}

function updatedLabel(task: KanbanTask): string {
  const relative = formatRelativeTime(task.updatedAt);
  if (relative === '') return '';
  return relative === 'now' ? 'Updated now' : `Updated ${relative} ago`;
}

function KanbanCardFooter({ task }: { readonly task: KanbanTask }) {
  const isAgent = task.updatedBy.kind === 'agent';
  const hasAssignee = task.assignee !== undefined && task.assignee.trim() !== '';
  const updated = updatedLabel(task);
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <PriorityBadge priority={task.priority} />
        {task.labels.map((label) => (
          <Badge key={label} variant="secondary" size="xs">
            {label}
          </Badge>
        ))}
        {task.archived ? (
          <Badge variant="outline" size="xs">
            Archived
          </Badge>
        ) : null}
      </div>
      <div className="type-caption flex shrink-0 items-center gap-1.5 text-muted-foreground">
        {hasAssignee ? <span className="max-w-24 truncate">{task.assignee}</span> : null}
        {isAgent ? (
          <span className="inline-flex items-center text-info" title="Last updated by an agent">
            <Robot size={12} aria-hidden="true" />
          </span>
        ) : null}
        {updated === '' ? null : <span className="tabular-nums">{updated}</span>}
      </div>
    </div>
  );
}

/** Full card shows title, description and footer; the panel row keeps just the title on one line. */
function KanbanCardBody({ task, compact }: { readonly task: KanbanTask; readonly compact: boolean }) {
  if (compact) {
    return <p className="type-control min-w-0 flex-1 truncate font-medium text-foreground">{task.title}</p>;
  }
  return (
    <>
      <p className="type-control line-clamp-2 font-semibold text-foreground break-words">{task.title}</p>
      {task.description !== '' ? (
        <p className="type-caption line-clamp-2 text-muted-foreground break-words">{task.description}</p>
      ) : null}
      <KanbanCardFooter task={task} />
    </>
  );
}

export interface KanbanCardPreviewProps {
  readonly task: KanbanTask;
  readonly compact?: boolean;
}

/** Pure card visual shared by the board and the pointer drag overlay. */
export function KanbanCardPreview({ task, compact = false }: KanbanCardPreviewProps) {
  return (
    <Card variant="elevated" radius="lg" padding="none" className="bg-surface-subtle/50">
      <CardContent
        className={compact ? 'flex items-center gap-1.5 px-2.5 py-2' : 'flex flex-col gap-1.5 p-3'}
      >
        <KanbanCardBody task={task} compact={compact} />
      </CardContent>
    </Card>
  );
}

export interface KanbanCardProps {
  readonly task: KanbanTask;
  readonly columns: readonly KanbanColumnSummary[];
  readonly compact?: boolean;
  readonly dragging: boolean;
  readonly disabled: boolean;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>, task: KanbanTask) => void;
  readonly shouldSuppressClick: () => boolean;
  readonly onEdit: (task: KanbanTask) => void;
  readonly onMove: (taskId: string, columnId: string) => void;
  readonly onToggleArchive: (task: KanbanTask) => void;
  readonly onDelete: (taskId: string) => void;
}

/**
 * One-step move for the panel row: forward to the next column, or back from the last one.
 * Mirrors the FigCraft panel arrows (→ on To do / Doing, ← on Done).
 */
function moveStep(
  task: KanbanTask,
  columns: readonly KanbanColumnSummary[],
): { readonly column: KanbanColumnSummary; readonly direction: 'next' | 'previous' } | null {
  const index = columns.findIndex((col) => col.id === task.columnId);
  if (index === -1) return null;
  const next = columns[index + 1];
  if (next !== undefined) return { column: next, direction: 'next' };
  const previous = columns[index - 1];
  return previous === undefined ? null : { column: previous, direction: 'previous' };
}

function KanbanCardMoveButton({
  task,
  columns,
  disabled,
  onMove,
}: {
  readonly task: KanbanTask;
  readonly columns: readonly KanbanColumnSummary[];
  readonly disabled: boolean;
  readonly onMove: (taskId: string, columnId: string) => void;
}) {
  const step = moveStep(task, columns);
  if (step === null) return null;
  const Icon = step.direction === 'next' ? ArrowRight : ArrowLeft;
  return (
    <div className="shrink-0" data-kanban-no-drag="true">
      <IconButton
        variant="ghost"
        size="icon-xs"
        label={`Move ${task.id} to ${step.column.title}`}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          onMove(task.id, step.column.id);
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <Icon size={13} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function KanbanCardActionsMenu({
  task,
  moveTargets,
  compact,
  disabled,
  onEdit,
  onMove,
  onToggleArchive,
  onDelete,
}: {
  readonly task: KanbanTask;
  readonly moveTargets: readonly KanbanColumnSummary[];
  readonly compact: boolean;
  readonly disabled: boolean;
  readonly onEdit: (task: KanbanTask) => void;
  readonly onMove: (taskId: string, columnId: string) => void;
  readonly onToggleArchive: (task: KanbanTask) => void;
  readonly onDelete: (taskId: string) => void;
}) {
  return (
    <div
      className={
        compact ? 'kanban-card-actions -mr-1 shrink-0' : 'kanban-card-actions -mt-0.5 -mr-1 shrink-0'
      }
      data-kanban-no-drag="true"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            variant="ghost"
            size="icon-xs"
            label={`Actions for ${task.id}`}
            disabled={disabled}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <DotsThree size={15} weight="bold" aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent align="end" className="w-44" onClick={(event) => event.stopPropagation()}>
            <DropdownMenuItem onSelect={() => onEdit(task)}>
              <PencilSimple size={14} aria-hidden="true" />
              Edit task
            </DropdownMenuItem>
            {moveTargets.length > 0 ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Move to</DropdownMenuLabel>
                {moveTargets.map((col) => (
                  <DropdownMenuItem key={col.id} onSelect={() => onMove(task.id, col.id)}>
                    <ArrowRight size={13} aria-hidden="true" />
                    <span className="truncate">{col.title}</span>
                  </DropdownMenuItem>
                ))}
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onToggleArchive(task)}>
              {task.archived ? (
                <>
                  <ArrowCounterClockwise size={14} aria-hidden="true" />
                  Restore
                </>
              ) : (
                <>
                  <Archive size={14} aria-hidden="true" />
                  Archive
                </>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(task.id)}>
              <Trash size={14} aria-hidden="true" />
              Delete task
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
    </div>
  );
}

export function KanbanCard({
  task,
  columns,
  compact = false,
  dragging,
  disabled,
  onPointerDown,
  shouldSuppressClick,
  onEdit,
  onMove,
  onToggleArchive,
  onDelete,
}: KanbanCardProps) {
  const moveTargets = columns.filter((col) => col.id !== task.columnId);
  const actions = (
    <KanbanCardActionsMenu
      task={task}
      moveTargets={moveTargets}
      compact={compact}
      disabled={disabled}
      onEdit={onEdit}
      onMove={onMove}
      onToggleArchive={onToggleArchive}
      onDelete={onDelete}
    />
  );

  return (
    <article
      aria-label={`${task.id}: ${task.title}`}
      data-slot="kanban-card"
      data-kanban-card={task.id}
      data-dragging={dragging ? 'true' : 'false'}
      data-archived={task.archived ? 'true' : 'false'}
      onPointerDown={(event) => onPointerDown(event, task)}
      className="kanban-card group relative cursor-grab select-none active:cursor-grabbing"
    >
      <Card
        variant="outlined"
        radius="lg"
        padding="none"
        interactive
        className="bg-surface-subtle/50"
        onClick={() => {
          if (shouldSuppressClick()) return;
          onEdit(task);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onEdit(task);
          }
        }}
        tabIndex={0}
      >
        {compact ? (
          <CardContent className="flex items-center gap-1.5 px-2.5 py-2">
            <KanbanCardBody task={task} compact />
            <KanbanCardMoveButton task={task} columns={columns} disabled={disabled} onMove={onMove} />
            {actions}
          </CardContent>
        ) : (
          <CardContent className="flex flex-col gap-1.5 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <KanbanCardBody task={task} compact={false} />
              </div>
              {actions}
            </div>
          </CardContent>
        )}
      </Card>
    </article>
  );
}

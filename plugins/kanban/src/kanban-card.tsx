import {
  Badge,
  Card,
  CardContent,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from '@dirijen/web-sdk/ui';
import {
  Archive,
  ArrowCounterClockwise,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  DotsThree,
  Minus,
  PencilSimple,
  Robot,
  Trash,
  WarningOctagon,
} from '@phosphor-icons/react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { type KanbanColumnSummary, type KanbanPriority, type KanbanTask, PRIORITY_LABELS } from './shared.ts';

function PriorityIndicator({ priority }: { readonly priority: KanbanPriority }) {
  const label = `Priority: ${PRIORITY_LABELS[priority]}`;
  switch (priority) {
    case 'urgent':
      return (
        <span
          role="img"
          title={label}
          aria-label={label}
          className="inline-flex shrink-0 items-center gap-1 text-destructive"
        >
          <WarningOctagon size={13} weight="fill" aria-hidden="true" />
        </span>
      );
    case 'high':
      return (
        <span
          role="img"
          title={label}
          aria-label={label}
          className="inline-flex shrink-0 items-center gap-1 text-warning"
        >
          <ArrowUp size={13} weight="bold" aria-hidden="true" />
        </span>
      );
    case 'low':
      return (
        <span
          role="img"
          title={label}
          aria-label={label}
          className="inline-flex shrink-0 items-center gap-1 text-muted-foreground/70"
        >
          <ArrowDown size={13} aria-hidden="true" />
        </span>
      );
    default:
      return (
        <span
          role="img"
          title={label}
          aria-label={label}
          className="inline-flex shrink-0 items-center gap-1 text-muted-foreground"
        >
          <Minus size={13} aria-hidden="true" />
        </span>
      );
  }
}

export interface KanbanCardPreviewProps {
  readonly task: KanbanTask;
  readonly compact?: boolean;
}

/** Pure card visual shared by the board and the pointer drag overlay. */
export function KanbanCardPreview({ task, compact = false }: KanbanCardPreviewProps) {
  const isAgent = task.updatedBy.kind === 'agent';
  const hasAssignee = task.assignee !== undefined && task.assignee.trim() !== '';

  return (
    <Card variant="elevated" radius="lg" padding="none">
      <CardContent className={cn('flex flex-col gap-1.5', compact ? 'px-2.5 py-2' : 'px-3 py-2.5')}>
        <div className="flex items-center gap-1.5">
          <PriorityIndicator priority={task.priority} />
          <span className="type-identifier text-muted-foreground">{task.id}</span>
        </div>
        <p className="type-control line-clamp-3 font-medium text-foreground break-words">{task.title}</p>
        {task.labels.length > 0 || hasAssignee || isAgent ? (
          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {task.labels.slice(0, 3).map((label) => (
                <Badge key={label} variant="secondary" size="xs">
                  {label}
                </Badge>
              ))}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {hasAssignee ? (
                <span className="type-caption max-w-20 truncate text-muted-foreground">{task.assignee}</span>
              ) : null}
              {isAgent ? (
                <span
                  className="type-caption inline-flex items-center gap-0.5 text-info"
                  title="Last updated by an agent"
                >
                  <Robot size={12} aria-hidden="true" />
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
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
  const isAgent = task.updatedBy.kind === 'agent';
  const moveTargets = columns.filter((col) => col.id !== task.columnId);
  const hasAssignee = task.assignee !== undefined && task.assignee.trim() !== '';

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
        <CardContent className={cn('flex flex-col gap-1.5', compact ? 'px-2.5 py-2' : 'px-3 py-2.5')}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <PriorityIndicator priority={task.priority} />
              <span className="type-identifier text-muted-foreground">{task.id}</span>
              {task.archived ? (
                <Badge variant="outline" size="xs">
                  Archived
                </Badge>
              ) : null}
            </div>
            <div className="kanban-card-actions -mt-0.5 -mr-1 shrink-0" data-kanban-no-drag="true">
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
                  <DropdownMenuContent
                    align="end"
                    className="w-44"
                    onClick={(event) => event.stopPropagation()}
                  >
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
          </div>

          <p className="type-control line-clamp-3 font-medium text-foreground break-words">{task.title}</p>

          {!compact && task.description !== '' ? (
            <p className="type-caption line-clamp-2 text-muted-foreground break-words">{task.description}</p>
          ) : null}

          {task.labels.length > 0 || hasAssignee || isAgent ? (
            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                {task.labels.map((label) => (
                  <Badge key={label} variant="secondary" size="xs">
                    {label}
                  </Badge>
                ))}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {hasAssignee ? (
                  <span className="type-caption max-w-24 truncate text-muted-foreground">
                    {task.assignee}
                  </span>
                ) : null}
                {isAgent ? (
                  <span
                    className="type-caption inline-flex items-center gap-0.5 text-info"
                    title="Last updated by an agent"
                  >
                    <Robot size={12} aria-hidden="true" />
                    {!compact ? <span>Agent</span> : null}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </article>
  );
}

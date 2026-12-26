import {
  Badge,
  Button,
  Card,
  CardContent,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  IconButton,
  Input,
  ScrollArea,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { DotsThree, PencilSimple, Plus, Trash, X } from '@phosphor-icons/react';
import { Fragment, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { KanbanCard } from './kanban-card.tsx';
import type { KanbanColumnSummary, KanbanTask } from './shared.ts';

export interface KanbanColumnProps {
  readonly column: KanbanColumnSummary;
  readonly allColumns: readonly KanbanColumnSummary[];
  readonly tasks: readonly KanbanTask[];
  readonly compact?: boolean;
  readonly listMode?: boolean;
  readonly dropActive: boolean;
  readonly dropInsertIndex: number | null;
  readonly draggingTaskId: string | null;
  readonly disabled: boolean;
  readonly canDelete: boolean;
  readonly onPointerDownCard: (event: ReactPointerEvent<HTMLElement>, task: KanbanTask) => void;
  readonly shouldSuppressClick: () => boolean;
  readonly onQuickCreate: (columnId: string, title: string) => Promise<boolean>;
  readonly onOpenFullCreate: (columnId: string) => void;
  readonly onEditTask: (task: KanbanTask) => void;
  readonly onMoveTask: (taskId: string, columnId: string) => void;
  readonly onToggleArchiveTask: (task: KanbanTask) => void;
  readonly onDeleteTask: (taskId: string) => void;
  readonly onEditColumn: (column: KanbanColumnSummary) => void;
  readonly onDeleteColumn: (column: KanbanColumnSummary) => void;
}

export function KanbanColumn({
  column,
  allColumns,
  tasks,
  compact = false,
  listMode = false,
  dropActive,
  dropInsertIndex,
  draggingTaskId,
  disabled,
  canDelete,
  onPointerDownCard,
  shouldSuppressClick,
  onQuickCreate,
  onOpenFullCreate,
  onEditTask,
  onMoveTask,
  onToggleArchiveTask,
  onDeleteTask,
  onEditColumn,
  onDeleteColumn,
}: KanbanColumnProps) {
  const [adding, setAdding] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (adding) inputRef.current?.focus({ preventScroll: true });
  }, [adding]);

  const submitQuickAdd = async (): Promise<void> => {
    const trimmed = draftTitle.trim();
    if (trimmed === '' || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onQuickCreate(column.id, trimmed);
      if (ok) {
        setDraftTitle('');
        inputRef.current?.focus({ preventScroll: true });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const cancelQuickAdd = (): void => {
    setDraftTitle('');
    setAdding(false);
  };

  // Indices passed from hit-testing exclude the dragged task itself, so mirror that index space here.
  const nonDraggedTasks = tasks.filter((task) => task.id !== draggingTaskId);
  let nonDraggedCursor = 0;

  return (
    <section
      data-slot="kanban-column"
      data-kanban-col={column.id}
      data-compact={compact ? 'true' : 'false'}
      data-list={listMode ? 'true' : 'false'}
      data-drop-active={dropActive ? 'true' : 'false'}
      aria-label={`${column.title} column`}
      className={cn(
        'kanban-lane flex min-h-0 flex-col rounded-xl bg-surface-subtle/75',
        listMode ? 'w-full' : 'h-full shrink-0',
      )}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <StatusDot tone={column.tone} />
          <h2 className="type-label truncate text-foreground">{column.title}</h2>
          {column.overWip ? (
            <Badge variant="destructive-subtle" size="count">
              {column.wipLimit !== undefined ? `${column.taskCount}/${column.wipLimit}` : column.taskCount}
            </Badge>
          ) : (
            <span className="type-caption tabular-nums text-muted-foreground">
              {column.wipLimit !== undefined ? `${column.taskCount}/${column.wipLimit}` : column.taskCount}
            </span>
          )}
        </div>
        <div className="kanban-lane-header-actions flex shrink-0 items-center gap-0.5">
          <IconButton
            variant="ghost"
            size="icon-xs"
            label={`Quick add task to ${column.title}`}
            disabled={disabled}
            onClick={() => setAdding(true)}
          >
            <Plus size={14} aria-hidden="true" />
          </IconButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                variant="ghost"
                size="icon-xs"
                label={`Column actions for ${column.title}`}
                disabled={disabled}
              >
                <DotsThree size={15} weight="bold" aria-hidden="true" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuPortal>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem onSelect={() => onOpenFullCreate(column.id)}>
                  <Plus size={14} aria-hidden="true" />
                  New detailed task
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onEditColumn(column)}>
                  <PencilSimple size={14} aria-hidden="true" />
                  Edit column
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  disabled={!canDelete}
                  onSelect={() => onDeleteColumn(column)}
                >
                  <Trash size={14} aria-hidden="true" />
                  Delete column…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenuPortal>
          </DropdownMenu>
        </div>
      </header>

      <ScrollArea className={listMode ? 'min-h-0' : 'min-h-0 flex-1'}>
        <div className="kanban-lane-scroll flex flex-col gap-2 px-2 pt-1 pb-2.5">
          {tasks.length === 0 && !adding ? (
            dropActive && dropInsertIndex !== null ? (
              <div className="kanban-drop-line" aria-hidden="true" />
            ) : (
              <p className="type-caption px-2 py-3 text-muted-foreground/70">No tasks</p>
            )
          ) : null}

          {tasks.map((task) => {
            const isDragged = task.id === draggingTaskId;
            const slotIndex = isDragged ? -1 : nonDraggedCursor;
            if (!isDragged) nonDraggedCursor += 1;
            const showLineBefore = dropActive && dropInsertIndex !== null && slotIndex === dropInsertIndex;
            return (
              <Fragment key={task.id}>
                {showLineBefore ? <div className="kanban-drop-line" aria-hidden="true" /> : null}
                <KanbanCard
                  task={task}
                  columns={allColumns}
                  compact={compact}
                  dragging={isDragged}
                  disabled={disabled}
                  onPointerDown={onPointerDownCard}
                  shouldSuppressClick={shouldSuppressClick}
                  onEdit={onEditTask}
                  onMove={onMoveTask}
                  onToggleArchive={onToggleArchiveTask}
                  onDelete={onDeleteTask}
                />
              </Fragment>
            );
          })}

          {dropActive &&
          dropInsertIndex !== null &&
          dropInsertIndex >= nonDraggedTasks.length &&
          tasks.length > 0 ? (
            <div className="kanban-drop-line" aria-hidden="true" />
          ) : null}

          {adding ? (
            <Card variant="outlined" radius="lg" padding="none">
              <CardContent className="flex flex-col gap-2 p-2">
                <Input
                  ref={inputRef}
                  size="sm"
                  value={draftTitle}
                  disabled={disabled || submitting}
                  placeholder="Task title… (Enter to save)"
                  onChange={(event) => setDraftTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void submitQuickAdd();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelQuickAdd();
                    }
                  }}
                />
                <div className="flex items-center justify-between gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    disabled={disabled || submitting || draftTitle.trim() === ''}
                    onClick={() => void submitQuickAdd()}
                  >
                    Add
                  </Button>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        cancelQuickAdd();
                        onOpenFullCreate(column.id);
                      }}
                    >
                      Details
                    </Button>
                    <IconButton
                      variant="ghost"
                      size="icon-xs"
                      label="Cancel quick add"
                      onClick={cancelQuickAdd}
                    >
                      <X size={13} aria-hidden="true" />
                    </IconButton>
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              onClick={() => setAdding(true)}
              className="w-full justify-start text-muted-foreground hover:text-foreground"
            >
              <Plus size={13} aria-hidden="true" />
              Add task
            </Button>
          )}
        </div>
      </ScrollArea>
    </section>
  );
}

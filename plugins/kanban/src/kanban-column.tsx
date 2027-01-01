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
import {
  Fragment,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { KanbanCard } from './kanban-card.tsx';
import type { KanbanColumnSummary, KanbanColumnTone, KanbanTask } from './shared.ts';

export interface KanbanColumnProps {
  readonly column: KanbanColumnSummary;
  readonly allColumns: readonly KanbanColumnSummary[];
  readonly tasks: readonly KanbanTask[];
  readonly compact?: boolean;
  readonly listMode?: boolean;
  readonly hideHeader?: boolean;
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

/** Count chips take the column tone, like the FigCraft lane counts (neutral grey, blue, green...). */
type CountVariant = 'secondary' | 'info-subtle' | 'warning-subtle' | 'success-subtle' | 'destructive-subtle';

const TONE_COUNT_VARIANT: Readonly<Record<KanbanColumnTone, CountVariant>> = {
  neutral: 'secondary',
  info: 'info-subtle',
  warning: 'warning-subtle',
  success: 'success-subtle',
  danger: 'destructive-subtle',
};

function KanbanColumnHeader({
  column,
  listMode,
  disabled,
  canDelete,
  onOpenFullCreate,
  onEditColumn,
  onDeleteColumn,
}: {
  readonly column: KanbanColumnSummary;
  readonly listMode: boolean;
  readonly disabled: boolean;
  readonly canDelete: boolean;
  readonly onOpenFullCreate: (columnId: string) => void;
  readonly onEditColumn: (column: KanbanColumnSummary) => void;
  readonly onDeleteColumn: (column: KanbanColumnSummary) => void;
}) {
  const countLabel =
    column.wipLimit !== undefined ? `${column.taskCount}/${column.wipLimit}` : column.taskCount;
  return (
    <header
      className={cn(
        'flex shrink-0 items-center justify-between gap-2',
        listMode ? 'h-6' : 'px-1 pt-0.5 pb-1',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <StatusDot tone={column.tone} />
        <h2 className="type-label truncate text-foreground">{column.title}</h2>
        <Badge
          variant={column.overWip ? 'destructive-subtle' : TONE_COUNT_VARIANT[column.tone]}
          size="count"
          className="tabular-nums"
        >
          {countLabel}
        </Badge>
      </div>
      {listMode ? null : (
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
      )}
    </header>
  );
}

function KanbanQuickAddFooter({
  columnId,
  adding,
  draftTitle,
  disabled,
  submitting,
  inputRef,
  onStartAdding,
  onChangeTitle,
  onSubmit,
  onCancel,
  onOpenFullCreate,
}: {
  readonly columnId: string;
  readonly adding: boolean;
  readonly draftTitle: string;
  readonly disabled: boolean;
  readonly submitting: boolean;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onStartAdding: () => void;
  readonly onChangeTitle: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
  readonly onOpenFullCreate: (columnId: string) => void;
}) {
  if (!adding) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={onStartAdding}
        className="w-full justify-start border-border-subtle bg-background text-muted-foreground hover:text-foreground"
      >
        <Plus size={13} aria-hidden="true" />
        Add card
      </Button>
    );
  }
  return (
    <Card variant="outlined" radius="lg" padding="none">
      <CardContent className="flex flex-col gap-2 p-2">
        <Input
          ref={inputRef}
          size="sm"
          value={draftTitle}
          disabled={disabled || submitting}
          placeholder="Task title… (Enter to save)"
          onChange={(event) => onChangeTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onSubmit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              onCancel();
            }
          }}
        />
        <div className="flex items-center justify-between gap-1.5">
          <Button
            type="button"
            size="xs"
            disabled={disabled || submitting || draftTitle.trim() === ''}
            onClick={onSubmit}
          >
            Add
          </Button>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                onCancel();
                onOpenFullCreate(columnId);
              }}
            >
              Details
            </Button>
            <IconButton variant="ghost" size="icon-xs" label="Cancel quick add" onClick={onCancel}>
              <X size={13} aria-hidden="true" />
            </IconButton>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function KanbanColumn({
  column,
  allColumns,
  tasks,
  compact = false,
  listMode = false,
  hideHeader = false,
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
        'kanban-lane flex min-h-0 flex-col',
        // Board columns are white cards on the grey board; panel lanes are an unboxed list.
        listMode ? 'w-full gap-1' : 'h-full shrink-0 rounded-xl border border-border-subtle bg-card p-3',
      )}
    >
      {hideHeader ? null : (
        <KanbanColumnHeader
          column={column}
          listMode={listMode}
          disabled={disabled}
          canDelete={canDelete}
          onOpenFullCreate={onOpenFullCreate}
          onEditColumn={onEditColumn}
          onDeleteColumn={onDeleteColumn}
        />
      )}

      <ScrollArea className="min-h-0 flex-1">
        <div className={cn('kanban-lane-scroll flex flex-col gap-2.5 pb-1', listMode ? 'gap-1.5' : 'pt-1')}>
          {tasks.length === 0 && !adding ? (
            dropActive && dropInsertIndex !== null ? (
              <div className="kanban-drop-line" aria-hidden="true" />
            ) : (
              <p className="type-caption px-1 py-2 text-muted-foreground/70">No tasks</p>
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

          {/* Panel lanes add tasks through the panel's Add task dialog, so only board columns get inline quick add. */}
          {listMode ? null : (
            <KanbanQuickAddFooter
              columnId={column.id}
              adding={adding}
              draftTitle={draftTitle}
              disabled={disabled}
              submitting={submitting}
              inputRef={inputRef}
              onStartAdding={() => setAdding(true)}
              onChangeTitle={setDraftTitle}
              onSubmit={() => void submitQuickAdd()}
              onCancel={cancelQuickAdd}
              onOpenFullCreate={onOpenFullCreate}
            />
          )}
        </div>
      </ScrollArea>
    </section>
  );
}

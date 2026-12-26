import { openOverlayPage } from '@dirijen/web-sdk/client';
import {
  Button,
  IconButton,
  Input,
  SearchInput,
  Select,
  SelectItem,
  Skeleton,
  StandalonePageTemplate,
  WorkbenchAlert,
  WorkbenchToolbar,
} from '@dirijen/web-sdk/ui';
import { Archive, ArrowSquareOut, ArrowsClockwise, Kanban, Plus } from '@phosphor-icons/react';
import { type CSSProperties, type RefObject, useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { resolveDefaultColumnId } from './domain.ts';
import { KanbanCardPreview } from './kanban-card.tsx';
import { KanbanColumn } from './kanban-column.tsx';
import { ColumnDialog, DeleteColumnDialog, TaskDialog } from './kanban-dialogs.tsx';
import { ProjectControls } from './project-controls.tsx';
import {
  DEFAULT_KANBAN_COLUMNS,
  KANBAN_PRIORITIES,
  type KanbanColumnSummary,
  type KanbanPriority,
  type KanbanTask,
  PAGE_PATH,
  PLUGIN_ID,
  PRIORITY_LABELS,
} from './shared.ts';
import { type KanbanBoardController, useKanbanBoard } from './use-kanban-board.ts';
import { useKanbanDnd } from './use-kanban-dnd.ts';

export function openKanbanPage(): void {
  openOverlayPage(PAGE_PATH);
}

export interface KanbanViewProps {
  readonly variant: 'page' | 'panel';
  readonly onBack?: (() => void) | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
}

interface TaskDialogState {
  readonly open: boolean;
  readonly mode: 'create' | 'edit';
  readonly columnId: string;
  readonly task: KanbanTask | null;
}

interface ColumnDialogState {
  readonly open: boolean;
  readonly column: KanbanColumnSummary | null;
}

type KanbanDnd = ReturnType<typeof useKanbanDnd>;

export function KanbanView({ variant, onBack, onOpenFullPage }: KanbanViewProps) {
  const state = useKanbanBoard();
  const isPage = variant === 'page';
  const boardScrollRef = useRef<HTMLDivElement>(null);

  const [panelDraft, setPanelDraft] = useState('');
  const [taskDialog, setTaskDialog] = useState<TaskDialogState>({
    open: false,
    mode: 'create',
    columnId: 'todo',
    task: null,
  });
  const [columnDialog, setColumnDialog] = useState<ColumnDialogState>({ open: false, column: null });
  const [deleteColumnTarget, setDeleteColumnTarget] = useState<KanbanColumnSummary | null>(null);

  const fallbackColumnId = resolveDefaultColumnId(state.board, state.settings.defaultColumnId);
  const missingDefaultCount = DEFAULT_KANBAN_COLUMNS.filter(
    (def) => !state.board.columns.some((col) => col.id === def.id),
  ).length;

  const handleDropTask = useCallback(
    (taskId: string, targetColumnId: string, targetIndex: number): void => {
      const existing = state.board.tasks.find((item) => item.id === taskId);
      if (existing === undefined) return;
      if (existing.columnId === targetColumnId && existing.order === targetIndex) return;
      void state.moveTask(taskId, targetColumnId, targetIndex);
    },
    [state],
  );
  const dnd = useKanbanDnd({
    disabled: state.busy,
    scrollContainerRef: boardScrollRef,
    onDropTask: handleDropTask,
  });

  const openCreateTask = useCallback(
    (columnId?: string): void => {
      setTaskDialog({ open: true, mode: 'create', columnId: columnId ?? fallbackColumnId, task: null });
    },
    [fallbackColumnId],
  );
  const openEditTask = useCallback((task: KanbanTask): void => {
    setTaskDialog({ open: true, mode: 'edit', columnId: task.columnId, task });
  }, []);
  const handleQuickCreate = useCallback(
    async (columnId: string, title: string): Promise<boolean> => {
      const res = await state.createTask({ title, columnId });
      return res !== null;
    },
    [state.createTask],
  );
  const handlePanelQuickAdd = useCallback(async (): Promise<void> => {
    const trimmed = panelDraft.trim();
    if (trimmed === '' || state.busy) return;
    const ok = await handleQuickCreate(fallbackColumnId, trimmed);
    if (ok) setPanelDraft('');
  }, [fallbackColumnId, handleQuickCreate, panelDraft, state.busy]);
  const handleToggleArchive = useCallback(
    (task: KanbanTask): void => {
      void state.updateTask(
        task.id,
        { archived: !task.archived },
        task.archived ? 'Task restored' : 'Task archived',
      );
    },
    [state.updateTask],
  );

  const restoreBanner =
    missingDefaultCount > 0 ? (
      <RestoreBanner
        count={missingDefaultCount}
        busy={state.busy}
        onRestore={() => void state.restoreColumns()}
      />
    ) : null;
  const alertRegion = <WorkbenchAlert message={state.error} />;
  const dialogs = (
    <KanbanDialogsHost
      state={state}
      taskDialog={taskDialog}
      columnDialog={columnDialog}
      deleteColumnTarget={deleteColumnTarget}
      onTaskDialogChange={setTaskDialog}
      onColumnDialogChange={setColumnDialog}
      onDeleteColumnTargetChange={setDeleteColumnTarget}
    />
  );
  const boardBody = (
    <BoardBody
      state={state}
      isListMode={!isPage}
      boardScrollRef={boardScrollRef}
      dnd={dnd}
      onQuickCreate={handleQuickCreate}
      onOpenCreate={openCreateTask}
      onEditTask={openEditTask}
      onToggleArchive={handleToggleArchive}
      onEditColumn={(column) => setColumnDialog({ open: true, column })}
      onAddColumn={() => setColumnDialog({ open: true, column: null })}
      onDeleteColumn={setDeleteColumnTarget}
    />
  );

  if (!isPage) {
    return (
      <div
        data-slot={PLUGIN_ID}
        data-variant="panel"
        className="@container/workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-sidebar text-foreground"
      >
        <PanelHeader
          state={state}
          panelDraft={panelDraft}
          onPanelDraftChange={setPanelDraft}
          onQuickAdd={handlePanelQuickAdd}
          onOpenFullPage={onOpenFullPage}
        />
        {restoreBanner}
        {alertRegion}
        {boardBody}
        <DragOverlay dnd={dnd} compact />
        {dialogs}
      </div>
    );
  }

  return (
    <StandalonePageTemplate
      layout="workbench"
      slot={PLUGIN_ID}
      title="Kanban"
      description={pageDescription(state)}
      icon={<Kanban size={18} aria-hidden="true" />}
      onBack={onBack}
      mainId="kanban-main"
      toolbar={<PageToolbar state={state} />}
      actions={<PageActions state={state} onOpenCreate={openCreateTask} />}
    >
      {restoreBanner}
      {alertRegion}
      {boardBody}
      <DragOverlay dnd={dnd} compact={false} />
      {dialogs}
    </StandalonePageTemplate>
  );
}

function pageDescription(state: KanbanBoardController): string {
  const prefix = `${state.project.name} (${state.project.key})`;
  const description = state.project.description?.trim() ?? '';
  return description !== ''
    ? `${prefix} — ${description}`
    : `${prefix} — Shared across all sessions with you and agents`;
}

function PageToolbar({ state }: { readonly state: KanbanBoardController }) {
  const activeAssigneeFilter = state.assigneeFilter === '' ? 'all' : state.assigneeFilter;
  return (
    <WorkbenchToolbar
      ariaLabel="Kanban board filters"
      className="border-b border-border-subtle bg-background/80 px-4 py-2"
      primary={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ProjectControls state={state} variant="page" />
          <SearchInput
            value={state.query}
            onValueChange={state.setQuery}
            placeholder="Filter tasks…"
            wrapperClassName="w-full max-w-xs"
            size="xs"
          />
          <Select
            value={state.priorityFilter}
            onValueChange={(value) => setPriority(state.setPriorityFilter, value)}
            placeholder="Priority"
            wrapperClassName="w-32 shrink-0"
            className="h-7"
          >
            <SelectItem value="all">All priorities</SelectItem>
            {KANBAN_PRIORITIES.map((priority) => (
              <SelectItem key={priority} value={priority}>
                {PRIORITY_LABELS[priority]}
              </SelectItem>
            ))}
          </Select>
          <Select
            value={activeAssigneeFilter}
            onValueChange={(value) => state.setAssigneeFilter(value === 'all' ? '' : value)}
            placeholder="Assignee"
            wrapperClassName="w-28 shrink-0"
            className="h-7"
          >
            <SelectItem value="all">Anyone</SelectItem>
            <SelectItem value="agent">Agent</SelectItem>
            <SelectItem value="human">Human</SelectItem>
          </Select>
          {state.hasFilters ? (
            <Button type="button" variant="ghost" size="xs" onClick={state.clearFilters}>
              Clear filters
            </Button>
          ) : null}
        </div>
      }
      actions={
        <span className="type-caption tabular-nums text-muted-foreground">
          {state.hasFilters
            ? `${state.view.tasks.length} of ${state.view.totalTasks} tasks`
            : `${state.view.totalTasks} active`}
        </span>
      }
    />
  );
}

interface PanelHeaderProps {
  readonly state: KanbanBoardController;
  readonly panelDraft: string;
  readonly onPanelDraftChange: (value: string) => void;
  readonly onQuickAdd: () => Promise<void>;
  readonly onOpenFullPage?: (() => void) | undefined;
}

function PanelHeader({
  state,
  panelDraft,
  onPanelDraftChange,
  onQuickAdd,
  onOpenFullPage,
}: PanelHeaderProps) {
  const fallbackColumnId = resolveDefaultColumnId(state.board, state.settings.defaultColumnId);
  const columnTitle = state.board.columns.find((col) => col.id === fallbackColumnId)?.title ?? 'board';
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border-subtle bg-sidebar px-3 py-2.5">
      <div className="flex items-center gap-1.5">
        <ProjectControls state={state} variant="panel" />
      </div>
      <div className="flex items-center gap-1.5">
        <SearchInput
          value={state.query}
          onValueChange={state.setQuery}
          placeholder="Search tasks…"
          wrapperClassName="min-w-0 flex-1"
          size="xs"
        />
        <IconButton
          variant="ghost"
          size="icon-xs"
          label="Refresh board"
          disabled={state.busy}
          onClick={() => void state.refreshBoard()}
        >
          <ArrowsClockwise size={14} aria-hidden="true" />
        </IconButton>
        {onOpenFullPage !== undefined ? (
          <IconButton variant="ghost" size="icon-xs" label="Open full Kanban board" onClick={onOpenFullPage}>
            <ArrowSquareOut size={14} aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        <Input
          size="sm"
          className="min-w-0 flex-1"
          value={panelDraft}
          disabled={state.busy}
          placeholder={`Add to ${columnTitle}… (Enter)`}
          onChange={(event) => onPanelDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void onQuickAdd();
            }
          }}
        />
        <IconButton
          variant="outline"
          size="icon-sm"
          label="Add task"
          disabled={state.busy || panelDraft.trim() === ''}
          onClick={() => void onQuickAdd()}
        >
          <Plus size={14} aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}

interface PageActionsProps {
  readonly state: KanbanBoardController;
  readonly onOpenCreate: (columnId?: string) => void;
}

function PageActions({ state, onOpenCreate }: PageActionsProps) {
  return (
    <>
      {state.view.archivedTasks > 0 || state.showArchived ? (
        <Button
          type="button"
          variant={state.showArchived ? 'secondary' : 'ghost'}
          size="xs"
          onClick={() => state.setShowArchived((prev) => !prev)}
        >
          <Archive size={13} aria-hidden="true" />
          Archived ({state.view.archivedTasks})
        </Button>
      ) : null}
      <IconButton
        variant="ghost"
        size="icon-xs"
        label="Refresh board"
        disabled={state.busy}
        onClick={() => void state.refreshBoard()}
      >
        <ArrowsClockwise size={14} aria-hidden="true" />
      </IconButton>
      <Button type="button" size="xs" disabled={state.busy} onClick={() => onOpenCreate()}>
        <Plus size={13} aria-hidden="true" />
        New task
      </Button>
    </>
  );
}

interface BoardBodyProps {
  readonly state: KanbanBoardController;
  readonly isListMode: boolean;
  readonly boardScrollRef: RefObject<HTMLDivElement | null>;
  readonly dnd: KanbanDnd;
  readonly onQuickCreate: (columnId: string, title: string) => Promise<boolean>;
  readonly onOpenCreate: (columnId?: string) => void;
  readonly onEditTask: (task: KanbanTask) => void;
  readonly onToggleArchive: (task: KanbanTask) => void;
  readonly onEditColumn: (column: KanbanColumnSummary) => void;
  readonly onAddColumn: () => void;
  readonly onDeleteColumn: (column: KanbanColumnSummary) => void;
}

function BoardBody(props: BoardBodyProps) {
  const { state, isListMode, boardScrollRef, dnd, ...handlers } = props;
  if (state.loading) return <BoardSkeleton isListMode={isListMode} />;
  return (
    <div
      ref={boardScrollRef}
      className={
        isListMode
          ? 'kanban-lane-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3'
          : 'kanban-board-scroll flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden p-4'
      }
    >
      {state.view.columns.map((column) => {
        const isTargetCol = dnd.dropTarget?.columnId === column.id;
        return (
          <KanbanColumn
            key={column.id}
            column={column}
            allColumns={state.view.columns}
            tasks={state.view.tasks.filter((task) => task.columnId === column.id)}
            compact={isListMode}
            listMode={isListMode}
            dropActive={isTargetCol}
            dropInsertIndex={isTargetCol ? (dnd.dropTarget?.index ?? null) : null}
            draggingTaskId={dnd.draggingTaskId}
            disabled={state.busy}
            canDelete={state.view.columns.length > 1}
            onPointerDownCard={dnd.startDrag}
            shouldSuppressClick={dnd.shouldSuppressClick}
            onQuickCreate={handlers.onQuickCreate}
            onOpenFullCreate={handlers.onOpenCreate}
            onEditTask={handlers.onEditTask}
            onMoveTask={(taskId, colId) => void state.moveTask(taskId, colId)}
            onToggleArchiveTask={handlers.onToggleArchive}
            onDeleteTask={(taskId) => void state.deleteTask(taskId)}
            onEditColumn={handlers.onEditColumn}
            onDeleteColumn={handlers.onDeleteColumn}
          />
        );
      })}
      {!isListMode ? (
        <div className="kanban-add-column-lane shrink-0 pt-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={state.busy}
            onClick={handlers.onAddColumn}
            className="w-full justify-start text-muted-foreground hover:text-foreground"
          >
            <Plus size={14} aria-hidden="true" />
            Add column
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function BoardSkeleton({ isListMode }: { readonly isListMode: boolean }) {
  return (
    <div
      className={
        isListMode
          ? 'flex min-h-0 flex-1 flex-col gap-2.5 p-3'
          : 'flex min-h-0 flex-1 gap-3 overflow-hidden p-3'
      }
    >
      <Skeleton className={isListMode ? 'h-20 w-full rounded-xl' : 'h-72 w-64 shrink-0 rounded-xl'} />
      <Skeleton className={isListMode ? 'h-20 w-full rounded-xl' : 'h-56 w-64 shrink-0 rounded-xl'} />
      <Skeleton className={isListMode ? 'h-20 w-full rounded-xl' : 'h-64 w-64 shrink-0 rounded-xl'} />
    </div>
  );
}

function DragOverlay({ dnd, compact }: { readonly dnd: KanbanDnd; readonly compact: boolean }) {
  if (dnd.activeDrag === null || typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="kanban-drag-overlay"
      style={
        {
          '--kanban-drag-w': `${Math.round(dnd.activeDrag.width)}px`,
          '--kanban-drag-x': `${Math.round(dnd.activeDrag.x)}px`,
          '--kanban-drag-y': `${Math.round(dnd.activeDrag.y)}px`,
        } as CSSProperties
      }
    >
      <KanbanCardPreview task={dnd.activeDrag.task} compact={compact} />
    </div>,
    document.body,
  );
}

function RestoreBanner({
  count,
  busy,
  onRestore,
}: {
  readonly count: number;
  readonly busy: boolean;
  readonly onRestore: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle px-3 py-1.5">
      <span className="type-caption text-muted-foreground">
        {count === 1 ? '1 default column is missing.' : `${count} default columns are missing.`}
      </span>
      <Button type="button" variant="outline" size="xs" disabled={busy} onClick={onRestore}>
        Restore columns
      </Button>
    </div>
  );
}

interface KanbanDialogsHostProps {
  readonly state: KanbanBoardController;
  readonly taskDialog: TaskDialogState;
  readonly columnDialog: ColumnDialogState;
  readonly deleteColumnTarget: KanbanColumnSummary | null;
  readonly onTaskDialogChange: (next: TaskDialogState) => void;
  readonly onColumnDialogChange: (next: ColumnDialogState) => void;
  readonly onDeleteColumnTargetChange: (column: KanbanColumnSummary | null) => void;
}

function KanbanDialogsHost(props: KanbanDialogsHostProps) {
  const { state, taskDialog, columnDialog, deleteColumnTarget } = props;
  return (
    <>
      <TaskDialog
        open={taskDialog.open}
        mode={taskDialog.mode}
        initialColumnId={taskDialog.columnId}
        task={taskDialog.task}
        columns={state.view.columns}
        busy={state.busy}
        projectLabel={`${state.project.name} (${state.project.key})`}
        onClose={() => props.onTaskDialogChange({ ...taskDialog, open: false })}
        onCreate={state.createTask}
        onUpdate={state.updateTask}
        onMove={state.moveTask}
        onDelete={state.deleteTask}
      />
      <ColumnDialog
        open={columnDialog.open}
        column={columnDialog.column}
        busy={state.busy}
        onClose={() => props.onColumnDialogChange({ open: false, column: null })}
        onSave={state.upsertColumn}
      />
      <DeleteColumnDialog
        open={deleteColumnTarget !== null}
        column={deleteColumnTarget}
        columns={state.view.columns}
        busy={state.busy}
        onClose={() => props.onDeleteColumnTargetChange(null)}
        onConfirm={state.deleteColumn}
      />
    </>
  );
}

function setPriority(setter: (value: 'all' | KanbanPriority) => void, value: string): void {
  if (value === 'all' || (KANBAN_PRIORITIES as readonly string[]).includes(value)) {
    setter(value as 'all' | KanbanPriority);
  }
}

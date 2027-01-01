import { openOverlayPage } from '@dirijen/web-sdk/client';
import {
  Badge,
  Button,
  ChoiceChipGroup,
  EmptyState,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchInput,
  Select,
  SelectItem,
  StandalonePageTemplate,
  WorkbenchAlert,
  WorkbenchToolbar,
} from '@dirijen/web-sdk/ui';
import {
  Archive,
  ArrowSquareOut,
  ArrowsClockwise,
  FunnelSimple,
  Kanban,
  MagnifyingGlass,
  Plus,
} from '@phosphor-icons/react';
import { type RefObject, useCallback, useRef, useState } from 'react';
import { resolveDefaultColumnId } from './domain.ts';
import { KanbanColumn } from './kanban-column.tsx';
import { ColumnDialog, DeleteColumnDialog, TaskDialog } from './kanban-dialogs.tsx';
import {
  BoardSkeleton,
  DragOverlay,
  MobileColumnTabs,
  PanelLoadError,
  RestoreBanner,
} from './kanban-view-parts.tsx';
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

  const [mobileColumnId, setMobileColumnId] = useState('all');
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
  const alertRegion = (
    <WorkbenchAlert
      message={state.error}
      action={
        state.error !== null && state.error !== '' ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={state.busy}
            onClick={() => void state.refreshBoard()}
          >
            Retry
          </Button>
        ) : undefined
      }
    />
  );
  // Panel-only: a failed first load replaces the whole body with a retry card.
  const panelLoadError =
    !isPage && !state.loading && state.error !== null && state.error !== '' && state.view.totalTasks === 0;
  // The panel toolbar only appears beside a populated board; loading, error and empty cards stand alone like the FigCraft states.
  const showPanelToolbar = !isPage && !state.loading && !panelLoadError && state.view.totalTasks > 0;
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
      mobileColumnId={mobileColumnId}
      onSelectMobileColumn={setMobileColumnId}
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
        className="@container/workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent text-foreground"
      >
        {showPanelToolbar ? (
          <PanelToolbar onAddTask={() => openCreateTask()} onOpenFullPage={onOpenFullPage} />
        ) : null}
        {restoreBanner}
        {panelLoadError ? (
          <PanelLoadError
            message={state.error ?? ''}
            busy={state.busy}
            onRetry={() => void state.refreshBoard()}
          />
        ) : (
          <>
            {alertRegion}
            {boardBody}
          </>
        )}
        <DragOverlay dnd={dnd} compact />
        {dialogs}
      </div>
    );
  }

  return (
    <StandalonePageTemplate
      layout="workbench"
      slot={PLUGIN_ID}
      title="Kanban Workbench"
      backLabel="Back to workspace"
      meta={<ProjectTaskBadge state={state} />}
      onBack={onBack}
      mainId="kanban-main"
      toolbar={<PageToolbar state={state} onOpenCreate={openCreateTask} />}
      actions={<PageStatus busy={state.busy} />}
    >
      {restoreBanner}
      {alertRegion}
      {boardBody}
      <DragOverlay dnd={dnd} compact={false} />
      {dialogs}
    </StandalonePageTemplate>
  );
}

function ProjectTaskBadge({ state }: { readonly state: KanbanBoardController }) {
  return (
    <Badge variant="success-subtle" size="sm" className="tabular-nums">
      {`${state.project.name} · ${state.view.totalTasks} tasks`}
    </Badge>
  );
}

function PageStatus({ busy }: { readonly busy: boolean }) {
  return (
    <span className="type-caption text-muted-foreground">
      {busy ? 'Saving…' : 'Synced'} · Scrollable columns
    </span>
  );
}

type TaskChipId = 'all' | 'assigned' | 'high';

function activeTaskChip(state: KanbanBoardController): TaskChipId {
  if (state.priorityFilter === 'high') return 'high';
  if (state.assigneeFilter === 'human') return 'assigned';
  return 'all';
}

/** The three header chips cover the common filters; the Filter popover keeps the full set. */
function applyTaskChip(state: KanbanBoardController, id: string): void {
  if (id === 'assigned') {
    state.setPriorityFilter('all');
    state.setAssigneeFilter('human');
  } else if (id === 'high') {
    state.setPriorityFilter('high');
    state.setAssigneeFilter('');
  } else {
    state.setPriorityFilter('all');
    state.setAssigneeFilter('');
  }
}

function PageToolbar({
  state,
  onOpenCreate,
}: {
  readonly state: KanbanBoardController;
  readonly onOpenCreate: (columnId?: string) => void;
}) {
  return (
    <WorkbenchToolbar
      ariaLabel="Kanban board filters"
      className="border-b border-border-subtle bg-background px-4 py-2"
      primary={
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <ProjectControls state={state} variant="page" />
          <Badge variant="secondary" size="sm" className="tabular-nums">
            {`${state.view.totalTasks} tasks`}
          </Badge>
          <span aria-hidden="true" className="hidden h-4 w-px bg-border sm:block" />
          <ChoiceChipGroup
            aria-label="Task filters"
            items={[
              { id: 'all', label: 'All' },
              { id: 'assigned', label: 'Assigned to me' },
              { id: 'high', label: 'High priority' },
            ]}
            selectedId={activeTaskChip(state)}
            onSelect={(id) => applyTaskChip(state, id)}
            density="compact"
            tone="neutral"
            className="w-auto flex-nowrap"
          />
        </div>
      }
      actions={
        <div className="flex shrink-0 items-center gap-2">
          <FilterPopover state={state} />
          <Button type="button" size="sm" disabled={state.busy} onClick={() => onOpenCreate()}>
            <Plus size={13} aria-hidden="true" />
            New card
          </Button>
        </div>
      }
    />
  );
}

/** Full filter set and board tools, tucked behind the design's Filter button. */
function FilterPopover({ state }: { readonly state: KanbanBoardController }) {
  const activeAssigneeFilter = state.assigneeFilter === '' ? 'all' : state.assigneeFilter;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <FunnelSimple size={13} aria-hidden="true" />
          Filter
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-72 flex-col gap-2.5 p-3">
        <SearchInput
          value={state.query}
          onValueChange={state.setQuery}
          placeholder="Filter tasks…"
          wrapperClassName="w-full"
          size="xs"
        />
        <Select
          value={state.priorityFilter}
          onValueChange={(value) => setPriority(state.setPriorityFilter, value)}
          placeholder="Priority"
          wrapperClassName="w-full"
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
          wrapperClassName="w-full"
          className="h-7"
        >
          <SelectItem value="all">Anyone</SelectItem>
          <SelectItem value="agent">Agent</SelectItem>
          <SelectItem value="human">Human</SelectItem>
        </Select>
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border-subtle pt-2.5">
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
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={state.busy}
            onClick={() => void state.refreshBoard()}
          >
            <ArrowsClockwise size={13} aria-hidden="true" />
            Refresh
          </Button>
          {state.hasFilters ? (
            <Button type="button" variant="ghost" size="xs" onClick={state.clearFilters}>
              Clear filters
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function PanelToolbar({
  onAddTask,
  onOpenFullPage,
}: {
  readonly onAddTask: () => void;
  readonly onOpenFullPage?: (() => void) | undefined;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3 pb-1">
      <Button type="button" size="xs" responsiveTouch onClick={onAddTask}>
        <Plus size={13} aria-hidden="true" />
        Add task
      </Button>
      {onOpenFullPage !== undefined ? (
        <Button type="button" variant="outline" size="xs" responsiveTouch onClick={onOpenFullPage}>
          Open full board
          <ArrowSquareOut size={13} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

interface BoardBodyProps {
  readonly state: KanbanBoardController;
  readonly isListMode: boolean;
  readonly mobileColumnId: string;
  readonly onSelectMobileColumn: (columnId: string) => void;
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
  const { state, isListMode, mobileColumnId, onSelectMobileColumn, boardScrollRef, dnd, ...handlers } = props;
  if (state.loading) return <BoardSkeleton isListMode={isListMode} />;
  // The panel's empty state is the FigCraft sheet card on its own, without any lanes behind it.
  if (isListMode && state.view.totalTasks === 0 && !state.hasFilters) {
    return (
      <div className="flex min-h-0 flex-1 flex-col p-3">
        <EmptyState
          variant="sheet"
          size="compact"
          iconTile={false}
          className="py-5"
          icon={<Kanban size={20} aria-hidden="true" />}
          title="No tasks yet"
          hint="Tasks appear here when a plan creates them."
        />
      </div>
    );
  }
  const populatedColumns = state.view.columns.filter((col) => col.taskCount > 0);
  const activeMobileCol = isListMode
    ? mobileColumnId === 'all'
      ? 'all'
      : (populatedColumns.find((col) => col.id === mobileColumnId)?.id ?? 'all')
    : 'all';
  const visibleColumns = isListMode
    ? activeMobileCol === 'all'
      ? populatedColumns
      : populatedColumns.filter((col) => col.id === activeMobileCol)
    : state.view.columns;
  const hideSingleColumnHeader = isListMode && activeMobileCol !== 'all' && populatedColumns.length > 1;
  if (state.hasFilters && state.view.tasks.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <EmptyState
          size={isListMode ? 'compact' : 'default'}
          icon={<MagnifyingGlass size={20} aria-hidden="true" />}
          title="No tasks match your filters"
          hint="Try a different search or clear your active filters."
          action={
            <Button type="button" variant="outline" size="xs" onClick={state.clearFilters}>
              Clear filters
            </Button>
          }
        />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isListMode ? (
        <MobileColumnTabs
          columns={state.view.columns}
          totalTasks={state.view.totalTasks}
          selectedId={activeMobileCol}
          onSelect={onSelectMobileColumn}
        />
      ) : null}
      <div
        ref={boardScrollRef}
        className={
          isListMode
            ? 'kanban-lane-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pt-1 pb-3'
            : 'kanban-board-scroll flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden bg-surface-subtle p-4'
        }
      >
        {visibleColumns.map((column) => {
          const isTargetCol = dnd.dropTarget?.columnId === column.id;
          return (
            <KanbanColumn
              key={column.id}
              column={column}
              allColumns={state.view.columns}
              tasks={state.view.tasks.filter((task) => task.columnId === column.id)}
              compact={isListMode}
              listMode={isListMode}
              hideHeader={hideSingleColumnHeader}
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

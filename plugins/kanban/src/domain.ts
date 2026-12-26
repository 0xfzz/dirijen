/**
 * Pure global Kanban board domain engine.
 *
 * Shared by both HTTP routes and `agent:tools` handlers so human and agent
 * mutations obey the exact same validation, contiguous ordering, WIP summary,
 * column-migration, and optimistic CAS revision guarantees.
 */
import { normalizeActor, normalizeLabels, normalizeTaskOrder } from './domain-normalize.ts';
import {
  COLUMN_ID_RE,
  DEFAULT_KANBAN_COLUMNS,
  isKanbanColumnTone,
  isKanbanPriority,
  KANBAN_LIMITS,
  type KanbanActor,
  type KanbanBoard,
  type KanbanBoardView,
  type KanbanColumn,
  type KanbanColumnSummary,
  type KanbanColumnTone,
  type KanbanFilter,
  type KanbanPriority,
  type KanbanTask,
} from './shared.ts';

export { createDefaultBoard, normalizeBoard } from './domain-normalize.ts';

export type KanbanErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'LIMIT_EXCEEDED'
  | 'CONFLICT';

export type KanbanResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: KanbanErrorCode; readonly message: string };

const ok = <T>(value: T): KanbanResult<T> => ({ ok: true, value });
const fail = <T>(code: KanbanErrorCode, message: string): KanbanResult<T> => ({
  ok: false,
  code,
  message,
});

function trimTo(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

function checkRevision(board: KanbanBoard, expectedRevision: number | undefined): KanbanResult<null> {
  if (expectedRevision === undefined) return ok(null);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    return fail('INVALID_INPUT', 'expectedRevision must be a non-negative integer');
  }
  if (board.revision !== expectedRevision) {
    return fail(
      'VERSION_CONFLICT',
      `board revision mismatch (expected ${expectedRevision}, current ${board.revision}); re-read board_get and retry`,
    );
  }
  return ok(null);
}

function countTasksByColumn(tasks: readonly KanbanTask[]): {
  readonly active: Map<string, number>;
  readonly archived: Map<string, number>;
  readonly totalArchived: number;
} {
  const active = new Map<string, number>();
  const archived = new Map<string, number>();
  let totalArchived = 0;
  for (const task of tasks) {
    if (!task.archived) {
      active.set(task.columnId, (active.get(task.columnId) ?? 0) + 1);
      continue;
    }
    totalArchived += 1;
    archived.set(task.columnId, (archived.get(task.columnId) ?? 0) + 1);
  }
  return { active, archived, totalArchived };
}

function summarizeColumns(
  columns: readonly KanbanColumn[],
  active: ReadonlyMap<string, number>,
  archived: ReadonlyMap<string, number>,
): KanbanColumnSummary[] {
  return columns.map((col) => {
    const taskCount = active.get(col.id) ?? 0;
    return {
      ...col,
      taskCount,
      archivedCount: archived.get(col.id) ?? 0,
      overWip: col.wipLimit !== undefined && taskCount > col.wipLimit,
    };
  });
}

interface NormalizedTaskFilter {
  readonly query: string;
  readonly label: string;
  readonly assignee: string;
}

function normalizeTaskFilter(filter: KanbanFilter): NormalizedTaskFilter {
  return {
    query: filter.query?.trim().toLowerCase() ?? '',
    label: filter.label?.trim().toLowerCase() ?? '',
    assignee: filter.assignee?.trim().toLowerCase() ?? '',
  };
}

function taskMatchesFilter(
  task: KanbanTask,
  filter: KanbanFilter,
  normalized: NormalizedTaskFilter,
): boolean {
  if (filter.includeArchived !== true && task.archived) return false;
  if (filter.columnId !== undefined && filter.columnId !== '' && task.columnId !== filter.columnId) {
    return false;
  }
  if (filter.priority !== undefined && task.priority !== filter.priority) return false;
  if (normalized.label !== '' && !task.labels.some((label) => label.toLowerCase() === normalized.label)) {
    return false;
  }
  if (normalized.assignee !== '' && (task.assignee ?? '').toLowerCase() !== normalized.assignee) {
    return false;
  }
  if (normalized.query !== '') {
    const haystack =
      `${task.id} ${task.title} ${task.description} ${task.assignee ?? ''} ${task.labels.join(' ')}`.toLowerCase();
    if (!haystack.includes(normalized.query)) return false;
  }
  return true;
}

/** Build a filtered board view with per-column counts and WIP flags. */
export function buildBoardView(board: KanbanBoard, filter: KanbanFilter = {}): KanbanBoardView {
  const counts = countTasksByColumn(board.tasks);
  const columns = summarizeColumns(board.columns, counts.active, counts.archived);
  const normalizedFilter = normalizeTaskFilter(filter);
  const tasks = board.tasks.filter((task) => taskMatchesFilter(task, filter, normalizedFilter));
  return {
    version: board.version,
    revision: board.revision,
    nextTaskNumber: board.nextTaskNumber,
    updatedAt: board.updatedAt,
    columns,
    tasks,
    totalTasks: board.tasks.length - counts.totalArchived,
    archivedTasks: counts.totalArchived,
  };
}

export interface CreateTaskInput {
  readonly title: string;
  readonly description?: string | undefined;
  readonly columnId?: string | undefined;
  readonly priority?: KanbanPriority | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly assignee?: string | undefined;
  readonly index?: number | undefined;
  readonly expectedRevision?: number | undefined;
}

/** Pick the safest existing column id for new tasks when no explicit column is requested. */
export function resolveDefaultColumnId(board: KanbanBoard, preferredColumnId?: string): string {
  const preferred = preferredColumnId?.trim();
  if (preferred !== undefined && preferred !== '' && board.columns.some((col) => col.id === preferred)) {
    return preferred;
  }
  const todo = board.columns.find((col) => col.id === 'todo');
  if (todo !== undefined) return todo.id;
  return board.columns[0]?.id ?? 'todo';
}

export function createTask(
  board: KanbanBoard,
  input: CreateTaskInput,
  actor: KanbanActor,
  now = Date.now(),
  taskIdPrefix = 'KB',
): KanbanResult<{ readonly board: KanbanBoard; readonly task: KanbanTask }> {
  const rev = checkRevision(board, input.expectedRevision);
  if (!rev.ok) return rev;
  if (board.tasks.length >= KANBAN_LIMITS.maxTasks) {
    return fail('LIMIT_EXCEEDED', `board already has ${KANBAN_LIMITS.maxTasks} tasks`);
  }
  const title = trimTo(input.title, KANBAN_LIMITS.maxTaskTitleLength);
  if (title === '') return fail('INVALID_INPUT', 'task title must be non-empty');
  const requestedColumn = input.columnId?.trim();
  const columnId =
    requestedColumn !== undefined && requestedColumn !== '' ? requestedColumn : resolveDefaultColumnId(board);
  if (!board.columns.some((col) => col.id === columnId)) {
    return fail('NOT_FOUND', `unknown column '${columnId}'`);
  }
  if (input.priority !== undefined && !isKanbanPriority(input.priority)) {
    return fail('INVALID_INPUT', `invalid priority '${String(input.priority)}'`);
  }
  const priority: KanbanPriority = input.priority ?? 'medium';
  const description = (input.description ?? '').slice(0, KANBAN_LIMITS.maxTaskDescriptionLength);
  const labels = normalizeLabels(input.labels);
  const assignee =
    input.assignee !== undefined && input.assignee.trim() !== ''
      ? trimTo(input.assignee, KANBAN_LIMITS.maxAssigneeLength)
      : undefined;

  const id = `${taskIdPrefix}-${board.nextTaskNumber}`;
  const columnTasks = board.tasks.filter((t) => t.columnId === columnId).sort((a, b) => a.order - b.order);
  const rawIndex =
    input.index !== undefined && Number.isInteger(input.index) ? input.index : columnTasks.length;
  const insertIndex = Math.max(0, Math.min(columnTasks.length, rawIndex));

  const newTask: KanbanTask = {
    id,
    title,
    description,
    columnId,
    order: insertIndex,
    priority,
    labels,
    ...(assignee !== undefined ? { assignee } : {}),
    archived: false,
    createdAt: now,
    updatedAt: now,
    updatedBy: normalizeActor(actor),
  };

  const nextColumnTasks = [...columnTasks];
  nextColumnTasks.splice(insertIndex, 0, newTask);
  const otherTasks = board.tasks.filter((t) => t.columnId !== columnId);
  const reorderedColumn = nextColumnTasks.map((task, idx) =>
    task.order === idx ? task : { ...task, order: idx },
  );
  const placedTask = reorderedColumn[insertIndex] ?? newTask;

  return ok({
    board: {
      ...board,
      revision: board.revision + 1,
      nextTaskNumber: board.nextTaskNumber + 1,
      updatedAt: now,
      tasks: normalizeTaskOrder([...otherTasks, ...reorderedColumn], board.columns),
    },
    task: placedTask,
  });
}

export interface UpdateTaskPatch {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly priority?: KanbanPriority | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly assignee?: string | null | undefined;
  readonly archived?: boolean | undefined;
  readonly expectedRevision?: number | undefined;
}

export function updateTask(
  board: KanbanBoard,
  taskId: string,
  patch: UpdateTaskPatch,
  actor: KanbanActor,
  now = Date.now(),
): KanbanResult<{ readonly board: KanbanBoard; readonly task: KanbanTask }> {
  const rev = checkRevision(board, patch.expectedRevision);
  if (!rev.ok) return rev;
  const idx = board.tasks.findIndex((t) => t.id === taskId);
  if (idx < 0) return fail('NOT_FOUND', `unknown task '${taskId}'`);
  const existing = board.tasks[idx];
  if (existing === undefined) return fail('NOT_FOUND', `unknown task '${taskId}'`);

  let title = existing.title;
  if (patch.title !== undefined) {
    title = trimTo(patch.title, KANBAN_LIMITS.maxTaskTitleLength);
    if (title === '') return fail('INVALID_INPUT', 'task title must be non-empty');
  }
  if (patch.priority !== undefined && !isKanbanPriority(patch.priority)) {
    return fail('INVALID_INPUT', `invalid priority '${String(patch.priority)}'`);
  }
  const description =
    patch.description !== undefined
      ? patch.description.slice(0, KANBAN_LIMITS.maxTaskDescriptionLength)
      : existing.description;
  const priority = patch.priority ?? existing.priority;
  const labels = patch.labels !== undefined ? normalizeLabels(patch.labels) : existing.labels;
  let assignee = existing.assignee;
  if (patch.assignee === null) {
    assignee = undefined;
  } else if (patch.assignee !== undefined) {
    const trimmed = trimTo(patch.assignee, KANBAN_LIMITS.maxAssigneeLength);
    assignee = trimmed === '' ? undefined : trimmed;
  }
  const archived = patch.archived !== undefined ? patch.archived : existing.archived;

  const updatedTask: KanbanTask = {
    id: existing.id,
    title,
    description,
    columnId: existing.columnId,
    order: existing.order,
    priority,
    labels,
    ...(assignee !== undefined ? { assignee } : {}),
    archived,
    createdAt: existing.createdAt,
    updatedAt: now,
    updatedBy: normalizeActor(actor),
  };

  const nextTasks = [...board.tasks];
  nextTasks[idx] = updatedTask;

  return ok({
    board: {
      ...board,
      revision: board.revision + 1,
      updatedAt: now,
      tasks: nextTasks,
    },
    task: updatedTask,
  });
}

export interface MoveTaskInput {
  readonly taskId: string;
  readonly columnId: string;
  readonly index?: number | undefined;
  readonly expectedRevision?: number | undefined;
}

export function moveTask(
  board: KanbanBoard,
  input: MoveTaskInput,
  actor: KanbanActor,
  now = Date.now(),
): KanbanResult<{ readonly board: KanbanBoard; readonly task: KanbanTask }> {
  const rev = checkRevision(board, input.expectedRevision);
  if (!rev.ok) return rev;
  const existing = board.tasks.find((t) => t.id === input.taskId);
  if (existing === undefined) return fail('NOT_FOUND', `unknown task '${input.taskId}'`);
  const targetColumnId = input.columnId.trim();
  if (!board.columns.some((col) => col.id === targetColumnId)) {
    return fail('NOT_FOUND', `unknown column '${targetColumnId}'`);
  }

  const remaining = board.tasks.filter((t) => t.id !== existing.id);
  const targetTasks = remaining
    .filter((t) => t.columnId === targetColumnId)
    .sort((a, b) => a.order - b.order);
  const rawIndex =
    input.index !== undefined && Number.isInteger(input.index) ? input.index : targetTasks.length;
  const insertIndex = Math.max(0, Math.min(targetTasks.length, rawIndex));

  const moved: KanbanTask = {
    ...existing,
    columnId: targetColumnId,
    order: insertIndex,
    updatedAt: now,
    updatedBy: normalizeActor(actor),
  };
  targetTasks.splice(insertIndex, 0, moved);
  const otherTasks = remaining.filter((t) => t.columnId !== targetColumnId);
  const nextTasks = normalizeTaskOrder([...otherTasks, ...targetTasks], board.columns);
  const placed = nextTasks.find((t) => t.id === existing.id) ?? moved;

  return ok({
    board: {
      ...board,
      revision: board.revision + 1,
      updatedAt: now,
      tasks: nextTasks,
    },
    task: placed,
  });
}

export function deleteTask(
  board: KanbanBoard,
  taskId: string,
  expectedRevision?: number,
  now = Date.now(),
): KanbanResult<{ readonly board: KanbanBoard; readonly deletedId: string }> {
  const rev = checkRevision(board, expectedRevision);
  if (!rev.ok) return rev;
  const existing = board.tasks.find((t) => t.id === taskId);
  if (existing === undefined) return fail('NOT_FOUND', `unknown task '${taskId}'`);
  const remaining = board.tasks.filter((t) => t.id !== taskId);
  return ok({
    board: {
      ...board,
      revision: board.revision + 1,
      updatedAt: now,
      tasks: normalizeTaskOrder(remaining, board.columns),
    },
    deletedId: taskId,
  });
}

export interface UpsertColumnInput {
  readonly id: string;
  readonly title: string;
  readonly tone?: KanbanColumnTone | undefined;
  readonly wipLimit?: number | null | undefined;
  readonly index?: number | undefined;
  readonly expectedRevision?: number | undefined;
}

export function upsertColumn(
  board: KanbanBoard,
  input: UpsertColumnInput,
  now = Date.now(),
): KanbanResult<{ readonly board: KanbanBoard; readonly column: KanbanColumn }> {
  const rev = checkRevision(board, input.expectedRevision);
  if (!rev.ok) return rev;
  const id = input.id.trim();
  if (!COLUMN_ID_RE.test(id)) {
    return fail('INVALID_INPUT', `column id '${id}' must match ${COLUMN_ID_RE.source}`);
  }
  const title = trimTo(input.title, KANBAN_LIMITS.maxColumnTitleLength);
  if (title === '') return fail('INVALID_INPUT', 'column title must be non-empty');
  if (input.tone !== undefined && !isKanbanColumnTone(input.tone)) {
    return fail('INVALID_INPUT', `invalid column tone '${String(input.tone)}'`);
  }

  const existingIdx = board.columns.findIndex((col) => col.id === id);
  if (existingIdx < 0 && board.columns.length >= KANBAN_LIMITS.maxColumns) {
    return fail('LIMIT_EXCEEDED', `board already has ${KANBAN_LIMITS.maxColumns} columns`);
  }
  const existing = existingIdx >= 0 ? board.columns[existingIdx] : undefined;
  const tone: KanbanColumnTone = input.tone ?? existing?.tone ?? 'neutral';
  let wipLimit = existing?.wipLimit;
  if (input.wipLimit === null) {
    wipLimit = undefined;
  } else if (input.wipLimit !== undefined) {
    if (
      !Number.isInteger(input.wipLimit) ||
      input.wipLimit < 1 ||
      input.wipLimit > KANBAN_LIMITS.maxWipLimit
    ) {
      return fail('INVALID_INPUT', `wipLimit must be an integer between 1 and ${KANBAN_LIMITS.maxWipLimit}`);
    }
    wipLimit = input.wipLimit;
  }

  const column: KanbanColumn = {
    id,
    title,
    tone,
    ...(wipLimit !== undefined ? { wipLimit } : {}),
  };

  const without = board.columns.filter((col) => col.id !== id);
  const defaultIdx = existingIdx >= 0 ? existingIdx : without.length;
  const rawIdx = input.index !== undefined && Number.isInteger(input.index) ? input.index : defaultIdx;
  const insertIdx = Math.max(0, Math.min(without.length, rawIdx));
  without.splice(insertIdx, 0, column);

  return ok({
    board: {
      ...board,
      revision: board.revision + 1,
      updatedAt: now,
      columns: without,
      tasks: normalizeTaskOrder(board.tasks, without),
    },
    column,
  });
}

export function restoreDefaultColumns(
  board: KanbanBoard,
  now = Date.now(),
): KanbanResult<{ readonly board: KanbanBoard; readonly restoredCount: number }> {
  const existingById = new Map(board.columns.map((col) => [col.id, col]));
  const missing = DEFAULT_KANBAN_COLUMNS.filter((col) => !existingById.has(col.id));
  if (missing.length === 0) {
    return ok({ board, restoredCount: 0 });
  }
  const merged: KanbanColumn[] = [];
  const placedIds = new Set<string>();
  for (const def of DEFAULT_KANBAN_COLUMNS) {
    const existing = existingById.get(def.id);
    merged.push(existing ?? { ...def });
    placedIds.add(def.id);
  }
  for (const col of board.columns) {
    if (!placedIds.has(col.id)) merged.push(col);
  }
  if (merged.length > KANBAN_LIMITS.maxColumns) {
    return fail('LIMIT_EXCEEDED', `restoring default columns would exceed ${KANBAN_LIMITS.maxColumns}`);
  }
  return ok({
    board: {
      ...board,
      revision: board.revision + 1,
      updatedAt: now,
      columns: merged,
      tasks: normalizeTaskOrder(board.tasks, merged),
    },
    restoredCount: missing.length,
  });
}

export function deleteColumn(
  board: KanbanBoard,
  columnId: string,
  moveTasksToColumnId: string | undefined,
  expectedRevision?: number,
  now = Date.now(),
): KanbanResult<{ readonly board: KanbanBoard; readonly deletedId: string; readonly movedTasks: number }> {
  const rev = checkRevision(board, expectedRevision);
  if (!rev.ok) return rev;
  const target = board.columns.find((col) => col.id === columnId);
  if (target === undefined) return fail('NOT_FOUND', `unknown column '${columnId}'`);
  if (board.columns.length <= 1) {
    return fail('CONFLICT', 'cannot delete the last remaining column');
  }
  const tasksInColumn = board.tasks.filter((task) => task.columnId === columnId);
  const nextColumns = board.columns.filter((col) => col.id !== columnId);
  let migratedTasks = board.tasks;
  if (tasksInColumn.length > 0) {
    const fallbackId = moveTasksToColumnId?.trim();
    if (fallbackId === undefined || fallbackId === '' || fallbackId === columnId) {
      return fail(
        'INVALID_INPUT',
        `column '${columnId}' has ${tasksInColumn.length} task(s); pass moveTasksTo with another column id`,
      );
    }
    if (!nextColumns.some((col) => col.id === fallbackId)) {
      return fail('NOT_FOUND', `migration target column '${fallbackId}' does not exist`);
    }
    const existingTargetCount = board.tasks.filter((task) => task.columnId === fallbackId).length;
    let offset = 0;
    migratedTasks = board.tasks.map((task) => {
      if (task.columnId !== columnId) return task;
      const moved = { ...task, columnId: fallbackId, order: existingTargetCount + offset, updatedAt: now };
      offset += 1;
      return moved;
    });
  }

  return ok({
    board: {
      ...board,
      revision: board.revision + 1,
      updatedAt: now,
      columns: nextColumns,
      tasks: normalizeTaskOrder(migratedTasks, nextColumns),
    },
    deletedId: columnId,
    movedTasks: tasksInColumn.length,
  });
}

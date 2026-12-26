/**
 * Defensive board normalization helpers for `plugins/kanban`.
 *
 * Turns untrusted persisted KV data into a valid `KanbanBoard` while
 * guaranteeing contiguous column/task order and safe numeric bounds.
 */
import {
  BOARD_SCHEMA_VERSION,
  COLUMN_ID_RE,
  DEFAULT_KANBAN_COLUMNS,
  isKanbanColumnTone,
  isKanbanPriority,
  isRecord,
  KANBAN_LIMITS,
  type KanbanActor,
  type KanbanBoard,
  type KanbanColumn,
  type KanbanColumnTone,
  type KanbanTask,
} from './shared.ts';

function trimTo(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

export function normalizeLabels(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = trimTo(item, KANBAN_LIMITS.maxLabelLength);
    if (clean === '') continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push(clean);
    if (labels.length >= KANBAN_LIMITS.maxLabelsPerTask) break;
  }
  return labels;
}

export function normalizeActor(raw: unknown): KanbanActor {
  if (!isRecord(raw)) return { kind: 'human', label: 'You' };
  const kind = raw['kind'] === 'agent' ? 'agent' : 'human';
  const sessionId =
    typeof raw['sessionId'] === 'string' && raw['sessionId'].trim() !== ''
      ? raw['sessionId'].trim()
      : undefined;
  const label =
    typeof raw['label'] === 'string' && raw['label'].trim() !== ''
      ? trimTo(raw['label'], KANBAN_LIMITS.maxActorLabelLength)
      : kind === 'agent'
        ? 'Agent'
        : 'You';
  return {
    kind,
    ...(sessionId !== undefined ? { sessionId } : {}),
    label,
  };
}

function normalizeWipLimit(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const rounded = Math.trunc(raw);
  if (rounded < 1) return undefined;
  return Math.min(KANBAN_LIMITS.maxWipLimit, rounded);
}

function normalizeColumn(raw: unknown): KanbanColumn | undefined {
  if (!isRecord(raw)) return undefined;
  const id = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
  if (!COLUMN_ID_RE.test(id)) return undefined;
  const title =
    typeof raw['title'] === 'string' ? trimTo(raw['title'], KANBAN_LIMITS.maxColumnTitleLength) : '';
  if (title === '') return undefined;
  const tone: KanbanColumnTone = isKanbanColumnTone(raw['tone']) ? raw['tone'] : 'neutral';
  const wipLimit = normalizeWipLimit(raw['wipLimit']);
  return {
    id,
    title,
    tone,
    ...(wipLimit !== undefined ? { wipLimit } : {}),
  };
}

function bucketTasksByColumn(
  tasks: readonly KanbanTask[],
  columns: readonly KanbanColumn[],
  fallbackColumnId: string,
): Map<string, KanbanTask[]> {
  const columnIds = new Set(columns.map((column) => column.id));
  const buckets = new Map<string, KanbanTask[]>();
  for (const column of columns) buckets.set(column.id, []);
  for (const task of tasks) {
    const columnId = columnIds.has(task.columnId) ? task.columnId : fallbackColumnId;
    const list = buckets.get(columnId);
    if (list !== undefined) list.push(columnId === task.columnId ? task : { ...task, columnId });
  }
  return buckets;
}

function orderColumnTasks(list: readonly KanbanTask[]): KanbanTask[] {
  return [...list]
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map((task, index) => (task.order === index ? task : { ...task, order: index }));
}

export function normalizeTaskOrder(
  tasks: readonly KanbanTask[],
  columns: readonly KanbanColumn[],
): KanbanTask[] {
  const fallbackColumnId = columns[0]?.id ?? 'todo';
  const buckets = bucketTasksByColumn(tasks, columns, fallbackColumnId);
  const ordered: KanbanTask[] = [];
  for (const column of columns) {
    ordered.push(...orderColumnTasks(buckets.get(column.id) ?? []));
  }
  return ordered;
}

function parseTaskNumber(id: string): number {
  const match = /^[A-Z][A-Z0-9]*-(\d+)$/.exec(id);
  if (match === null) return 0;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function normalizeTask(
  raw: unknown,
  validColumns: ReadonlySet<string>,
  fallbackColumnId: string,
  now: number,
): KanbanTask | undefined {
  if (!isRecord(raw)) return undefined;
  const id = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
  const title =
    typeof raw['title'] === 'string' ? trimTo(raw['title'], KANBAN_LIMITS.maxTaskTitleLength) : '';
  if (id === '' || title === '') return undefined;
  const description =
    typeof raw['description'] === 'string'
      ? raw['description'].slice(0, KANBAN_LIMITS.maxTaskDescriptionLength)
      : '';
  const rawColumnId = typeof raw['columnId'] === 'string' ? raw['columnId'].trim() : '';
  const columnId = validColumns.has(rawColumnId) ? rawColumnId : fallbackColumnId;
  const rawOrder = raw['order'];
  const order =
    typeof rawOrder === 'number' && Number.isFinite(rawOrder) ? Math.max(0, Math.trunc(rawOrder)) : 0;
  const priority = isKanbanPriority(raw['priority']) ? raw['priority'] : 'medium';
  const labels = normalizeLabels(raw['labels']);
  const assignee =
    typeof raw['assignee'] === 'string' && raw['assignee'].trim() !== ''
      ? trimTo(raw['assignee'], KANBAN_LIMITS.maxAssigneeLength)
      : undefined;
  const archived = raw['archived'] === true;
  const createdAt =
    typeof raw['createdAt'] === 'number' && Number.isFinite(raw['createdAt']) ? raw['createdAt'] : now;
  const updatedAt =
    typeof raw['updatedAt'] === 'number' && Number.isFinite(raw['updatedAt']) ? raw['updatedAt'] : createdAt;
  const updatedBy = normalizeActor(raw['updatedBy']);
  return {
    id,
    title,
    description,
    columnId,
    order,
    priority,
    labels,
    ...(assignee !== undefined ? { assignee } : {}),
    archived,
    createdAt,
    updatedAt,
    updatedBy,
  };
}

function collectColumns(raw: unknown): KanbanColumn[] {
  const columns: KanbanColumn[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw)) {
    for (const candidate of raw) {
      const col = normalizeColumn(candidate);
      if (col === undefined || seen.has(col.id)) continue;
      seen.add(col.id);
      columns.push(col);
      if (columns.length >= KANBAN_LIMITS.maxColumns) break;
    }
  }
  return columns.length > 0 ? columns : DEFAULT_KANBAN_COLUMNS.map((col) => ({ ...col }));
}

function collectTasks(
  raw: unknown,
  columns: readonly KanbanColumn[],
  now: number,
): { readonly tasks: KanbanTask[]; readonly maxTaskNumber: number } {
  const validColumnIds = new Set(columns.map((col) => col.id));
  const fallbackColumnId = columns[0]?.id ?? 'todo';
  const seen = new Set<string>();
  const tasks: KanbanTask[] = [];
  let maxTaskNumber = 0;
  if (Array.isArray(raw)) {
    for (const candidate of raw) {
      const task = normalizeTask(candidate, validColumnIds, fallbackColumnId, now);
      if (task === undefined || seen.has(task.id)) continue;
      seen.add(task.id);
      maxTaskNumber = Math.max(maxTaskNumber, parseTaskNumber(task.id));
      tasks.push(task);
      if (tasks.length >= KANBAN_LIMITS.maxTasks) break;
    }
  }
  return { tasks: normalizeTaskOrder(tasks, columns), maxTaskNumber };
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Build a fresh default board with the 5 standard columns. */
export function createDefaultBoard(now = Date.now()): KanbanBoard {
  return {
    version: BOARD_SCHEMA_VERSION,
    revision: 0,
    nextTaskNumber: 1,
    updatedAt: now,
    columns: DEFAULT_KANBAN_COLUMNS.map((col) => ({ ...col })),
    tasks: [],
  };
}

/** Defensively decode untrusted persisted KV data into a valid {@link KanbanBoard}. */
export function normalizeBoard(raw: unknown, now = Date.now()): KanbanBoard {
  if (!isRecord(raw)) return createDefaultBoard(now);
  const columns = collectColumns(raw['columns']);
  const { tasks, maxTaskNumber } = collectTasks(raw['tasks'], columns, now);
  const rawRevision = raw['revision'];
  const revision =
    typeof rawRevision === 'number' && Number.isFinite(rawRevision) && rawRevision >= 0
      ? Math.trunc(rawRevision)
      : 0;
  const parsedNext =
    typeof raw['nextTaskNumber'] === 'number' &&
    Number.isFinite(raw['nextTaskNumber']) &&
    raw['nextTaskNumber'] >= 1
      ? Math.trunc(raw['nextTaskNumber'])
      : 1;
  return {
    version: BOARD_SCHEMA_VERSION,
    revision,
    nextTaskNumber: Math.max(parsedNext, maxTaskNumber + 1),
    updatedAt: finiteNumber(raw['updatedAt'], now),
    columns,
    tasks,
  };
}

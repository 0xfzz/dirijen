import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  buildBoardView,
  createDefaultBoard,
  createTask,
  deleteColumn,
  deleteTask,
  moveTask,
  normalizeBoard,
  resolveDefaultColumnId,
  restoreDefaultColumns,
  updateTask,
  upsertColumn,
} from '../src/domain.ts';
import { DEFAULT_KANBAN_COLUMNS, KANBAN_LIMITS, type KanbanActor } from '../src/shared.ts';

const HUMAN: KanbanActor = { kind: 'human', label: 'You' };
const AGENT: KanbanActor = { kind: 'agent', sessionId: 'ses_1', label: 'Agent' };

test('createDefaultBoard creates 5 standard columns with monotonic revision 0', () => {
  const board = createDefaultBoard(1000);
  assert.equal(board.revision, 0);
  assert.equal(board.nextTaskNumber, 1);
  assert.deepEqual(
    board.columns.map((c) => c.id),
    DEFAULT_KANBAN_COLUMNS.map((c) => c.id),
  );
  assert.equal(board.tasks.length, 0);
});

test('task create, update, move, delete maintain contiguous order and CAS revision', () => {
  let board = createDefaultBoard(100);
  const c1 = createTask(board, { title: 'First', columnId: 'todo', priority: 'high', labels: ['UI', 'ui', ''] }, HUMAN, 101);
  assert.equal(c1.ok, true);
  if (!c1.ok) return;
  board = c1.value.board;
  assert.equal(c1.value.task.id, 'KB-1');
  assert.deepEqual(c1.value.task.labels, ['UI']);
  assert.equal(board.revision, 1);

  const c2 = createTask(board, { title: 'Second', columnId: 'todo', index: 0 }, AGENT, 102);
  assert.equal(c2.ok, true);
  if (!c2.ok) return;
  board = c2.value.board;
  assert.equal(c2.value.task.id, 'KB-2');
  assert.equal(board.revision, 2);
  assert.deepEqual(
    board.tasks.filter((t) => t.columnId === 'todo').map((t) => [t.id, t.order]),
    [
      ['KB-2', 0],
      ['KB-1', 1],
    ],
  );

  // Stale expectedRevision fails with VERSION_CONFLICT.
  const stale = updateTask(board, 'KB-1', { title: 'Stale', expectedRevision: 0 }, HUMAN, 103);
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.code, 'VERSION_CONFLICT');

  const updated = updateTask(
    board,
    'KB-1',
    { title: 'First updated', assignee: 'agent', archived: false, expectedRevision: 2 },
    AGENT,
    104,
  );
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  board = updated.value.board;
  assert.equal(updated.value.task.title, 'First updated');
  assert.equal(updated.value.task.assignee, 'agent');
  assert.equal(updated.value.task.updatedBy.kind, 'agent');

  const moved = moveTask(board, { taskId: 'KB-1', columnId: 'in-progress', index: 0, expectedRevision: 3 }, AGENT, 105);
  assert.equal(moved.ok, true);
  if (!moved.ok) return;
  board = moved.value.board;
  assert.equal(moved.value.task.columnId, 'in-progress');
  assert.equal(moved.value.task.order, 0);
  assert.equal(board.tasks.find((t) => t.id === 'KB-2')?.order, 0);

  const deleted = deleteTask(board, 'KB-2', 4, 106);
  assert.equal(deleted.ok, true);
  if (!deleted.ok) return;
  board = deleted.value.board;
  assert.equal(board.tasks.length, 1);
  assert.equal(board.tasks[0]?.id, 'KB-1');
});

test('column upsert and delete enforce migration and non-empty board', () => {
  let board = createDefaultBoard(1);
  const t1 = createTask(board, { title: 'T1', columnId: 'review' }, HUMAN, 2);
  assert.equal(t1.ok, true);
  if (!t1.ok) return;
  board = t1.value.board;

  const added = upsertColumn(board, { id: 'qa', title: 'QA', tone: 'warning', wipLimit: 1, index: 3 }, 3);
  assert.equal(added.ok, true);
  if (!added.ok) return;
  board = added.value.board;
  assert.equal(board.columns[3]?.id, 'qa');

  // Cannot delete non-empty column without moveTasksTo.
  const noMigration = deleteColumn(board, 'review', undefined, undefined, 4);
  assert.equal(noMigration.ok, false);
  if (!noMigration.ok) assert.equal(noMigration.code, 'INVALID_INPUT');

  const deleted = deleteColumn(board, 'review', 'qa', undefined, 5);
  assert.equal(deleted.ok, true);
  if (!deleted.ok) return;
  board = deleted.value.board;
  assert.equal(deleted.value.movedTasks, 1);
  assert.equal(board.tasks[0]?.columnId, 'qa');

  const view = buildBoardView(board);
  assert.equal(view.columns.find((c) => c.id === 'qa')?.taskCount, 1);
  assert.equal(view.columns.find((c) => c.id === 'qa')?.overWip, false);

  // Over-WIP flag triggers when taskCount > wipLimit.
  const t2 = createTask(board, { title: 'T2', columnId: 'qa' }, AGENT, 6);
  assert.equal(t2.ok, true);
  if (!t2.ok) return;
  const overView = buildBoardView(t2.value.board);
  assert.equal(overView.columns.find((c) => c.id === 'qa')?.overWip, true);
});

test('buildBoardView filters by column, priority, label, assignee, query, and archive flag', () => {
  let board = createDefaultBoard(1);
  board = (() => {
    const a = createTask(board, { title: 'Auth bug', columnId: 'todo', priority: 'urgent', labels: ['security'], assignee: 'human' }, HUMAN, 2);
    assert.ok(a.ok);
    const b = createTask(a.value.board, { title: 'UI polish', columnId: 'done', priority: 'low', labels: ['ui'], assignee: 'agent' }, AGENT, 3);
    assert.ok(b.ok);
    const c = updateTask(b.value.board, 'KB-2', { archived: true }, AGENT, 4);
    assert.ok(c.ok);
    return c.value.board;
  })();

  assert.equal(buildBoardView(board).tasks.length, 1);
  assert.equal(buildBoardView(board, { includeArchived: true }).tasks.length, 2);
  assert.equal(buildBoardView(board, { priority: 'urgent' }).tasks.length, 1);
  assert.equal(buildBoardView(board, { label: 'SECURITY' }).tasks.length, 1);
  assert.equal(buildBoardView(board, { assignee: 'HUMAN' }).tasks.length, 1);
  assert.equal(buildBoardView(board, { query: 'kb-1' }).tasks.length, 1);
  assert.equal(buildBoardView(board, { query: 'missing' }).tasks.length, 0);
});

test('resolveDefaultColumnId falls back cleanly when todo column has been deleted', () => {
  let board = createDefaultBoard(1);
  for (const colId of ['backlog', 'todo', 'in-progress', 'review'] as const) {
    const res = deleteColumn(board, colId, 'done', undefined, 2);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    board = res.value.board;
  }
  assert.deepEqual(
    board.columns.map((c) => c.id),
    ['done'],
  );
  assert.equal(resolveDefaultColumnId(board, 'todo'), 'done');
  const created = createTask(board, { title: 'After deleting todo' }, HUMAN, 3);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.value.task.columnId, 'done');

  const restored = restoreDefaultColumns(created.value.board, 4);
  assert.equal(restored.ok, true);
  if (!restored.ok) return;
  assert.equal(restored.value.restoredCount, 4);
  assert.deepEqual(
    restored.value.board.columns.map((c) => c.id),
    DEFAULT_KANBAN_COLUMNS.map((c) => c.id),
  );
  assert.equal(restored.value.board.tasks[0]?.columnId, 'done');
});

test('normalizeBoard is crash-free and preserves contiguous invariants across arbitrary inputs', async () => {
  await fc.assert(
    fc.property(fc.anything(), (raw) => {
      const board = normalizeBoard(raw, 5000);
      assert.ok(board.columns.length >= 1 && board.columns.length <= KANBAN_LIMITS.maxColumns);
      assert.ok(board.tasks.length <= KANBAN_LIMITS.maxTasks);
      assert.ok(Number.isInteger(board.revision) && board.revision >= 0);
      assert.ok(Number.isInteger(board.nextTaskNumber) && board.nextTaskNumber >= 1);
      const colIds = new Set(board.columns.map((c) => c.id));
      const seenTasks = new Set<string>();
      for (const task of board.tasks) {
        assert.ok(colIds.has(task.columnId), 'no orphaned tasks');
        assert.equal(seenTasks.has(task.id), false, 'unique task ids');
        seenTasks.add(task.id);
      }
      for (const col of board.columns) {
        const orders = board.tasks
          .filter((t) => t.columnId === col.id)
          .map((t) => t.order);
        assert.deepEqual(
          orders,
          orders.map((_, idx) => idx),
          'contiguous column order 0..n-1',
        );
      }
    }),
    { numRuns: 100 },
  );
});

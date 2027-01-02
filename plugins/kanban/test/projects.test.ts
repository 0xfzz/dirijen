import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createDefaultBoard, createTask } from '../src/domain.ts';
import {
  buildProjectBoardView,
  createDefaultWorkspace,
  createProject,
  deleteProject,
  listProjectSummaries,
  normalizeWorkspace,
  resolveProject,
  resolveProjectForTask,
  updateProject,
} from '../src/projects.ts';
import { KANBAN_LIMITS, PROJECTS_SCHEMA_VERSION, type KanbanWorkspaceState } from '../src/shared.ts';

const HUMAN = { kind: 'human' as const, label: 'You' };

test('normalizeWorkspace creates a default KB project and migrates legacy board state', () => {
  const empty = normalizeWorkspace(undefined, undefined, 100);
  assert.equal(empty.version, PROJECTS_SCHEMA_VERSION);
  assert.equal(empty.activeProjectId, 'default');
  assert.equal(empty.projects.length, 1);
  const createdDefault = empty.projects[0];
  assert.equal(createdDefault?.key, 'KB');
  assert.equal(createdDefault?.board.columns.length, 5);
  assert.equal(createdDefault?.board.revision, 0);

  const legacy = createDefaultBoard(50);
  const created = createTask(legacy, { title: 'Legacy task', columnId: 'todo' }, HUMAN, 60);
  assert.ok(created.ok);
  const migrated = normalizeWorkspace(undefined, created.value.board, 100);
  assert.equal(migrated.projects[0]?.board.tasks[0]?.id, 'KB-1');
  assert.equal(migrated.projects[0]?.board.revision, created.value.board.revision);
});

test('createProject derives unique ids/keys and enforces conflicts and limits', () => {
  let state: KanbanWorkspaceState = createDefaultWorkspace(1);
  const first = createProject(state, { name: 'Web App' }, 2);
  assert.ok(first.ok);
  assert.equal(first.value.project.id, 'web-app');
  assert.equal(first.value.project.key, 'WA');
  state = first.value.state;

  const second = createProject(state, { name: 'Web App' }, 3);
  assert.ok(second.ok);
  assert.equal(second.value.project.id, 'web-app-2');
  assert.equal(second.value.project.key, 'WA2');
  state = second.value.state;

  const dupKey = createProject(state, { name: 'Other', key: 'WA' }, 4);
  assert.equal(dupKey.ok, false);
  if (!dupKey.ok) assert.equal(dupKey.code, 'CONFLICT');

  const badKey = createProject(state, { name: 'Bad', key: '1' }, 4);
  assert.equal(badKey.ok, false);
  if (!badKey.ok) assert.equal(badKey.code, 'INVALID_INPUT');

  const dupId = createProject(state, { name: 'Another', id: 'web-app' }, 4);
  assert.equal(dupId.ok, false);
  if (!dupId.ok) assert.equal(dupId.code, 'CONFLICT');

  let full = state;
  while (full.projects.length < KANBAN_LIMITS.maxProjects) {
    const res = createProject(full, { name: `Project ${full.projects.length}` }, 10 + full.projects.length);
    assert.ok(res.ok);
    full = res.value.state;
  }
  const overLimit = createProject(full, { name: 'One too many' }, 999);
  assert.equal(overLimit.ok, false);
  if (!overLimit.ok) assert.equal(overLimit.code, 'LIMIT_EXCEEDED');
});

test('updateProject edits name/description/active project and deleteProject guards the last project', () => {
  let state: KanbanWorkspaceState = createDefaultWorkspace(1);
  const web = createProject(state, { name: 'Web App', description: 'Site' }, 2);
  assert.ok(web.ok);
  state = web.value.state;

  const renamed = updateProject(
    state,
    'web-app',
    { name: 'Web', description: null, setDefault: true },
    3,
  );
  assert.ok(renamed.ok);
  assert.equal(renamed.value.project.name, 'Web');
  assert.equal(renamed.value.project.description, undefined);
  assert.equal(renamed.value.state.activeProjectId, 'web-app');
  state = renamed.value.state;

  const unknown = updateProject(state, 'missing', { name: 'X' }, 4);
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.code, 'NOT_FOUND');

  const removedDefault = deleteProject(state, 'default', 5);
  assert.ok(removedDefault.ok);
  state = removedDefault.value.state;
  assert.equal(state.activeProjectId, 'web-app');

  const lastDelete = deleteProject(state, 'web-app', 6);
  assert.equal(lastDelete.ok, false);
  if (!lastDelete.ok) assert.equal(lastDelete.code, 'CONFLICT');

  const mobile = createProject(state, { name: 'Mobile' }, 7);
  assert.ok(mobile.ok);
  state = mobile.value.state;
  const activeDelete = deleteProject(state, 'web-app', 8);
  assert.ok(activeDelete.ok);
  assert.equal(activeDelete.value.state.activeProjectId, 'mobile');
});

test('project resolution, task prefixes, board views, and duplicate-key normalization', () => {
  let state: KanbanWorkspaceState = createDefaultWorkspace(1);
  const web = createProject(state, { name: 'Web App', key: 'WEB' }, 2);
  assert.ok(web.ok);
  state = web.value.state;

  const webProject = state.projects.find((project) => project.id === 'web-app');
  assert.ok(webProject);
  const created = createTask(
    webProject.board,
    { title: 'Ship it' },
    { kind: 'agent', sessionId: 'ses_1', label: 'Agent' },
    3,
    webProject.key,
  );
  assert.ok(created.ok);
  assert.equal(created.value.task.id, 'WEB-1');
  state = {
    ...state,
    projects: state.projects.map((project) =>
      project.id === 'web-app' ? { ...project, board: created.value.board } : project,
    ),
  };

  assert.equal(resolveProject(state, 'web-app').ok, true);
  assert.equal(resolveProject(state, 'web').ok, true);
  const missing = resolveProject(state, 'nope');
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.code, 'NOT_FOUND');

  const byTask = resolveProjectForTask(state, 'WEB-1');
  assert.ok(byTask.ok);
  if (byTask.ok) assert.equal(byTask.value.id, 'web-app');
  const explicit = resolveProjectForTask(state, 'KB-404', 'web-app');
  assert.ok(explicit.ok);
  if (explicit.ok) assert.equal(explicit.value.id, 'web-app');

  const updatedWeb = state.projects.find((project) => project.id === 'web-app');
  assert.ok(updatedWeb);
  const view = buildProjectBoardView(state, updatedWeb);
  assert.equal(view.project.id, 'web-app');
  assert.equal(view.project.taskCount, 1);
  assert.equal(view.totalTasks, 1);
  assert.ok(view.projects.some((entry) => entry.id === 'default' && entry.isDefault));
  assert.equal(listProjectSummaries(state).length, state.projects.length);

  const deduped = normalizeWorkspace({
    version: PROJECTS_SCHEMA_VERSION,
    activeProjectId: 'alpha',
    projects: [
      { id: 'alpha', name: 'Alpha', key: 'DUP', board: { columns: [], tasks: [] } },
      { id: 'beta', name: 'Beta', key: 'DUP', board: { columns: [], tasks: [] } },
    ],
  });
  assert.deepEqual(
    deduped.projects.map((project) => project.key),
    ['DUP', 'DUP2'],
  );
  assert.equal(deduped.projects.length, 2);
});

test('normalizeWorkspace is crash-free and keeps workspace invariants across arbitrary inputs', async () => {
  await fc.assert(
    fc.property(fc.anything(), fc.anything(), (rawProjects, rawLegacy) => {
      const workspace = normalizeWorkspace(rawProjects, rawLegacy, 5000);
      assert.ok(workspace.projects.length >= 1 && workspace.projects.length <= KANBAN_LIMITS.maxProjects);
      const ids = new Set<string>();
      const keys = new Set<string>();
      for (const project of workspace.projects) {
        assert.equal(ids.has(project.id), false, 'unique project ids');
        ids.add(project.id);
        assert.equal(keys.has(project.key), false, 'unique project keys');
        keys.add(project.key);
        assert.ok(project.name.length > 0, 'non-empty project name');
        assert.ok(project.board.columns.length >= 1, 'project board has columns');
      }
      assert.ok(ids.has(workspace.activeProjectId), 'active project exists');
      assert.equal(listProjectSummaries(workspace).length, workspace.projects.length);
    }),
    { numRuns: 100 },
  );
});

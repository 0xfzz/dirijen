import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createAgentToolRegistry,
  createAgentToolState,
  type AgentToolStateBackend,
  type PluginKvScope,
  type PluginScopedDb,
  type PluginServerContext,
  validateAgentToolArgs,
} from '@dirijen/web-sdk/server';
import { createDefaultBoard, createTask } from '../src/domain.ts';
import { onStart } from '../src/server.ts';
import {
  BOARD_KV_KEY,
  BOARD_KV_SCOPE,
  type KanbanWorkspaceState,
  PROJECTS_KV_KEY,
} from '../src/shared.ts';

function createFakeContext() {
  const kv = new Map<string, Map<string, unknown>>();
  const scopeMap = (scope: string): Map<string, unknown> => {
    let inner = kv.get(scope);
    if (inner === undefined) {
      inner = new Map();
      kv.set(scope, inner);
    }
    return inner;
  };
  const published: Array<{ type: string; data: unknown }> = [];
  const routes: Array<{ path: string; app: { fetch(req: Request): Promise<Response> | Response } }> = [];
  const registry = createAgentToolRegistry();
  const gen = registry.beginGeneration('kanban');

  const scopedDb: PluginScopedDb = {
    pluginId: 'kanban',
    get: ((key: string, scope?: PluginKvScope) => scopeMap(scope ?? 'global').get(key)) as PluginScopedDb['get'],
    set: (key, value, scope) => {
      scopeMap(scope ?? 'global').set(key, value);
    },
    delete: (key, scope) => scopeMap(scope ?? 'global').delete(key),
    keys: (scope) => [...scopeMap(scope ?? 'global').keys()],
    all: ((scope?: PluginKvScope) => Object.fromEntries(scopeMap(scope ?? 'global'))) as PluginScopedDb['all'],
    settings: (() => ({})) as PluginScopedDb['settings'],
    saveSettings: () => {},
    migrate: () => false,
    appliedMigrations: () => [],
    transaction: (fn) => fn(),
  };

  const backend: AgentToolStateBackend = {
    get: (_p, scope, key) => scopedDb.get(key, scope),
    set: (_p, scope, key, value) => scopedDb.set(key, value, scope),
    delete: (_p, scope, key) => scopedDb.delete(key, scope),
    keys: (_p, scope) => scopedDb.keys(scope),
    all: (_p, scope) => scopedDb.all(scope),
  };

  const ctx = {
    scopedDb,
    events: {
      publish: (type: string, data: unknown) => {
        published.push({ type, data });
      },
    },
    agentTools: {
      registerTool: (
        spec: Parameters<typeof registry.registerTool>[2],
        handler: Parameters<typeof registry.registerTool>[3],
      ) => registry.registerTool('kanban', gen, spec, handler),
      registerGuide: (markdown: string, metadata?: Parameters<typeof registry.registerGuide>[3]) =>
        registry.registerGuide('kanban', gen, markdown, metadata),
    },
    routes: {
      mount: (path: string, app: { fetch(req: Request): Promise<Response> | Response }) => {
        routes.push({ path, app });
      },
      use: () => {},
    },
    log: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  } as unknown as PluginServerContext;

  const callTool = async (name: string, args: unknown, sessionId = 'ses_agent') => {
    const tool = registry.getTool('kanban', name);
    assert.ok(tool, `tool ${name} registered`);
    const validation = validateAgentToolArgs(tool.inputSchema, args);
    assert.equal(validation.ok, true, `args valid for ${name}: ${validation.errors.join('; ')}`);
    const state = createAgentToolState({
      pluginId: 'kanban',
      sessionId,
      readOnly: tool.readOnly,
      backend,
    });
    return tool.handler(args, {
      pluginId: 'kanban',
      toolName: name,
      sessionId,
      cwd: '/workspace',
      callId: `call_${name}`,
      settings: {},
      log: ctx.log!,
      signal: new AbortController().signal,
      state,
    });
  };

  const fetchRoute = async (method: string, path: string, body?: unknown) => {
    const mounted = routes[0];
    assert.ok(mounted, 'kanban route mounted');
    const url = `http://127.0.0.1${path}`;
    const res = await mounted.app.fetch(
      new Request(url, {
        method,
        ...(body !== undefined
          ? {
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {}),
      }),
    );
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  return { ctx, registry, scopedDb, published, callTool, fetchRoute };
}

test('human HTTP routes and agent tools share global board state seamlessly', async () => {
  const { ctx, registry, scopedDb, published, callTool, fetchRoute } = createFakeContext();
  onStart(ctx);

  const guide = registry.getGuide('kanban');
  assert.ok(guide?.markdown.includes('Global Project-Based Kanban'));

  // Human creates a task via HTTP route.
  const created = await fetchRoute('POST', '/tasks', {
    title: 'Wire plugin discovery',
    columnId: 'todo',
    priority: 'high',
    labels: ['mcp'],
  });
  assert.equal(created.status, 201);
  assert.equal((created.json['task'] as { id: string }).id, 'KB-1');
  assert.equal(published.length, 1);
  assert.equal(published[0]?.type, 'plugin.kv.updated');

  // Agent in another session reads the global board and moves KB-1 to in-progress.
  const viewed = (await callTool('board_get', {}, 'ses_other')) as {
    revision: number;
    tasks: Array<{ id: string; columnId: string }>;
  };
  assert.equal(viewed.revision, 1);
  assert.equal(viewed.tasks.length, 1);
  assert.equal(viewed.tasks[0]?.id, 'KB-1');

  const moved = (await callTool(
    'task_move',
    { taskId: 'KB-1', columnId: 'in-progress', expectedRevision: 1 },
    'ses_other',
  )) as { revision: number; task: { columnId: string; updatedBy: { kind: string; sessionId: string } } };
  assert.equal(moved.revision, 2);
  assert.equal(moved.task.columnId, 'in-progress');
  assert.equal(moved.task.updatedBy.kind, 'agent');
  assert.equal(moved.task.updatedBy.sessionId, 'ses_other');

  // Read-only tool sees the move.
  const fetched = (await callTool('task_get', { taskId: 'KB-1' }, 'ses_third')) as {
    task: { columnId: string };
  };
  assert.equal(fetched.task.columnId, 'in-progress');

  // Agent creates a column and deletes a task; global KV stays coherent.
  await callTool('column_upsert', { id: 'qa', title: 'QA', tone: 'info' });
  const created2 = (await callTool('task_create', { title: 'Agent task', columnId: 'qa' })) as {
    task: { id: string };
  };
  assert.equal(created2.task.id, 'KB-2');

  const del = await callTool('task_delete', { taskId: 'KB-2' });
  assert.equal((del as { deletedId: string }).deletedId, 'KB-2');

  // Verify persistence lives strictly under global scope in the default project.
  const persisted = scopedDb.get(PROJECTS_KV_KEY, BOARD_KV_SCOPE) as KanbanWorkspaceState;
  const defaultProject = persisted.projects.find((project) => project.id === 'default');
  assert.deepEqual(
    defaultProject?.board.tasks.map((t) => t.id),
    ['KB-1'],
  );

  // Stale human mutation returns 409 VERSION_CONFLICT.
  const conflict = await fetchRoute('PATCH', '/tasks/KB-1', {
    title: 'Conflicting edit',
    expectedRevision: 1,
  });
  assert.equal(conflict.status, 409);

  // Human reads updated board view.
  const boardResp = await fetchRoute('GET', '/board');
  assert.equal(boardResp.status, 200);
  const columns = boardResp.json['columns'] as Array<{ id: string; taskCount: number }>;
  assert.equal(columns.find((c) => c.id === 'in-progress')?.taskCount, 1);
  assert.equal(columns.find((c) => c.id === 'qa')?.taskCount, 0);

  // Deleting empty column succeeds via HTTP.
  const colDel = await fetchRoute('DELETE', '/columns/qa');
  assert.equal(colDel.status, 200);
  assert.equal(colDel.json['movedTasks'], 0);

  // Human permanently deletes KB-1 via HTTP without moving it to another column.
  const taskDel = await fetchRoute('DELETE', '/tasks/KB-1');
  assert.equal(taskDel.status, 200);
  assert.equal(taskDel.json['deletedId'], 'KB-1');
  const afterDel = await fetchRoute('GET', '/board?includeArchived=true');
  assert.equal(afterDel.status, 200);
  assert.deepEqual(afterDel.json['tasks'], []);

  // Creating a task without an explicit column succeeds even when 'todo' was deleted.
  for (const colId of ['backlog', 'todo', 'in-progress', 'review'] as const) {
    const res = await fetchRoute('DELETE', `/columns/${colId}`);
    assert.equal(res.status, 200);
  }
  const fallbackCreated = await fetchRoute('POST', '/tasks', { title: 'Fallback task' });
  assert.equal(fallbackCreated.status, 201);
  assert.equal((fallbackCreated.json['task'] as { columnId: string }).columnId, 'done');

  const restored = await fetchRoute('POST', '/columns/restore-defaults');
  assert.equal(restored.status, 200);
  assert.equal(restored.json['restoredCount'], 4);
});

test('project routes and agent tools manage isolated global project boards', async () => {
  const { ctx, registry, published, callTool, fetchRoute } = createFakeContext();
  onStart(ctx);
  const guide = registry.getGuide('kanban');
  assert.ok(guide?.markdown.includes('project_list'));

  const initial = (await callTool('project_list', {})) as {
    activeProjectId: string;
    projects: Array<{ id: string; key: string; isDefault: boolean }>;
  };
  assert.equal(initial.activeProjectId, 'default');
  assert.deepEqual(
    initial.projects.map((p) => p.id),
    ['default'],
  );

  // HTTP create project does not steal active project unless requested.
  const createdWeb = await fetchRoute('POST', '/projects', { name: 'Web App', key: 'WEB' });
  assert.equal(createdWeb.status, 201);
  assert.equal((createdWeb.json['project'] as { id: string }).id, 'web-app');
  assert.equal((createdWeb.json['state'] as { activeProjectId: string }).activeProjectId, 'default');

  // Agent creates a default project and a task in another one.
  const mobile = (await callTool('project_create', {
    name: 'Mobile App',
    key: 'MOB',
    setDefault: true,
  })) as { activeProjectId: string; project: { id: string; key: string; isDefault: boolean } };
  assert.equal(mobile.activeProjectId, 'mobile-app');
  assert.equal(mobile.project.key, 'MOB');
  assert.equal(mobile.project.isDefault, true);

  const webTask = (await callTool('task_create', { projectId: 'web-app', title: 'Web task' })) as {
    projectId: string;
    task: { id: string };
  };
  assert.equal(webTask.projectId, 'web-app');
  assert.equal(webTask.task.id, 'WEB-1');

  const activeTask = (await callTool('task_create', { title: 'Active task' })) as {
    projectId: string;
    task: { id: string };
  };
  assert.equal(activeTask.projectId, 'mobile-app');
  assert.equal(activeTask.task.id, 'MOB-1');

  const webBoard = (await callTool('board_get', { projectId: 'WEB' })) as {
    project: { id: string; taskCount: number };
    tasks: Array<{ id: string }>;
  };
  assert.equal(webBoard.project.id, 'web-app');
  assert.equal(webBoard.project.taskCount, 1);
  assert.deepEqual(
    webBoard.tasks.map((t) => t.id),
    ['WEB-1'],
  );

  const foundTask = (await callTool('task_get', { taskId: 'WEB-1' })) as {
    projectId: string;
    task: { title: string };
  };
  assert.equal(foundTask.projectId, 'web-app');
  assert.equal(foundTask.task.title, 'Web task');

  const activeBoard = await fetchRoute('GET', '/board');
  assert.equal(activeBoard.status, 200);
  assert.equal((activeBoard.json['project'] as { id: string }).id, 'mobile-app');
  assert.deepEqual(
    (activeBoard.json['tasks'] as Array<{ id: string }>).map((t) => t.id),
    ['MOB-1'],
  );
  const webBoardHttp = await fetchRoute('GET', '/board?projectId=web-app');
  assert.deepEqual(
    (webBoardHttp.json['tasks'] as Array<{ id: string }>).map((t) => t.id),
    ['WEB-1'],
  );

  // Rename/description via HTTP and agent update, then delete project.
  const patched = await fetchRoute('PATCH', '/projects/web-app', {
    name: 'Website',
    description: 'Marketing site',
  });
  assert.equal(patched.status, 200);
  assert.equal((patched.json['project'] as { description: string }).description, 'Marketing site');

  const updated = (await callTool('project_update', {
    projectId: 'web-app',
    description: 'Public site',
  })) as { project: { description: string } };
  assert.equal(updated.project.description, 'Public site');

  const deleted = await fetchRoute('DELETE', '/projects/mobile-app');
  assert.equal(deleted.status, 200);
  assert.equal(deleted.json['activeProjectId'], 'default');

  const remaining = (await callTool('project_list', {})) as { projects: Array<{ id: string }> };
  assert.deepEqual(
    remaining.projects.map((p) => p.id).sort(),
    ['default', 'web-app'],
  );

  // Last remaining project cannot be deleted.
  const delDefault = await fetchRoute('DELETE', '/projects/default');
  assert.equal(delDefault.status, 200);
  const last = await fetchRoute('DELETE', '/projects/web-app');
  assert.equal(last.status, 409);
  await assert.rejects(
    () => callTool('project_delete', { projectId: 'web-app' }),
    /cannot delete the last remaining project/,
  );

  assert.ok(published.length > 0);
  assert.ok(published.every((entry) => entry.type === 'plugin.kv.updated'));
  assert.equal((published.at(-1)?.data as { key?: string }).key, 'projects');
});

test('legacy single-board KV migrates into the default project on read and first mutation', async () => {
  const { ctx, scopedDb, published, fetchRoute } = createFakeContext();
  const created = createTask(
    createDefaultBoard(10),
    { title: 'Legacy task', columnId: 'todo' },
    { kind: 'human', label: 'You' },
    20,
  );
  assert.ok(created.ok);
  scopedDb.set(BOARD_KV_KEY, created.value.board, BOARD_KV_SCOPE);
  onStart(ctx);

  const before = await fetchRoute('GET', '/board');
  assert.equal(before.status, 200);
  assert.equal((before.json['project'] as { id: string; key: string }).key, 'KB');
  assert.deepEqual(
    (before.json['tasks'] as Array<{ id: string }>).map((t) => t.id),
    ['KB-1'],
  );
  assert.equal(before.json['revision'], 1);
  assert.equal(scopedDb.get(PROJECTS_KV_KEY, BOARD_KV_SCOPE), undefined);

  const next = await fetchRoute('POST', '/tasks', { title: 'Fresh task' });
  assert.equal(next.status, 201);
  assert.equal((next.json['task'] as { id: string }).id, 'KB-2');
  const stored = scopedDb.get(PROJECTS_KV_KEY, BOARD_KV_SCOPE) as KanbanWorkspaceState;
  assert.equal(stored.projects[0]?.id, 'default');
  assert.deepEqual(
    stored.projects[0]?.board.tasks.map((t) => t.id),
    ['KB-1', 'KB-2'],
  );
  assert.ok(published.some((entry) => (entry.data as { key?: string }).key === 'projects'));
});

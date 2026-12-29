import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { PluginProvider } from '@dirijen/web-sdk/client/plugins/react';
import { createTask } from '../src/domain.ts';
import type { KanbanBoard, KanbanProject, KanbanWorkspaceState } from '../src/shared.ts';
import { useKanbanMutations } from '../src/use-kanban-mutations.ts';
import { type KanbanWorkspaceStore, type MutationResponse, useKanbanWorkspace } from '../src/use-kanban-workspace.ts';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function project(id: string, key: string, revision: number, updatedAt: number, withTask = false): KanbanProject {
  let board: KanbanBoard = {
    version: 1,
    revision,
    nextTaskNumber: 1,
    updatedAt,
    columns: [
      { id: 'todo', title: 'To Do', tone: 'info' },
      { id: 'done', title: 'Done', tone: 'success' },
    ],
    tasks: [],
  };
  if (withTask) {
    const created = createTask(board, { title: 'Synthetic task', columnId: 'todo' }, { kind: 'human' }, updatedAt);
    if (!created.ok) assert.fail(created.message);
    board = { ...created.value.board, revision, updatedAt };
  }
  return {
    id,
    name: id,
    key,
    board,
    createdAt: 1,
    updatedAt,
  };
}

function workspace(
  activeProjectId: string,
  revision: number,
  updatedAt: number,
  withTask = false,
): KanbanWorkspaceState {
  return {
    version: 2,
    activeProjectId,
    projects: [project('project-a', 'PAA', revision, updatedAt, withTask), project('project-b', 'PBB', 0, 1)],
    updatedAt,
  };
}

let observedStore: KanbanWorkspaceStore | null = null;
let observedMutations: ReturnType<typeof useKanbanMutations> | null = null;

function WorkspaceProbe() {
  observedStore = useKanbanWorkspace();
  return null;
}

function MutationProbe() {
  const store = useKanbanWorkspace();
  observedStore = store;
  const active = store.workspace.projects.find((entry) => entry.id === store.workspace.activeProjectId);
  const selected = active ?? store.workspace.projects[0];
  assert.ok(selected, 'synthetic workspace always contains a project');
  observedMutations = useKanbanMutations({
    store,
    board: selected.board,
    projectId: selected.id,
    defaultColumnId: 'todo',
  });
  return null;
}

async function withDom(run: () => Promise<void>): Promise<void> {
  const keys = ['window', 'document', 'Node', 'Element', 'Event', 'MutationObserver', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = new Map<string, { had: boolean; value: unknown }>();
  for (const key of keys) saved.set(key, { had: key in globalThis, value: Reflect.get(globalThis, key) });
  const win = new Window({ url: 'http://localhost/' });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    Event: win.Event,
    MutationObserver: win.MutationObserver,
  });
  try {
    await run();
  } finally {
    observedStore = null;
    observedMutations = null;
    for (const [key, previous] of saved) {
      if (previous.had) Reflect.set(globalThis, key, previous.value);
      else Reflect.deleteProperty(globalThis, key);
    }
    await win.close();
  }
}

function sdkFor(
  initial: KanbanWorkspaceState,
  calls: Map<string, Deferred<MutationResponse>>,
): Record<string, unknown> {
  return {
    api: {
      call: (request: { method: string; path: string }) => {
        if (request.method === 'GET') return Promise.resolve({ state: initial });
        const key = request.path.split('/api/plugins/kanban')[1] ?? request.path;
        const pending = calls.get(key);
        assert.ok(pending, `unexpected mutation path ${request.path}`);
        return pending.promise;
      },
    },
    events: { subscribe: () => () => {} },
  };
}

function currentWorkspace(): KanbanWorkspaceState {
  assert.ok(observedStore, 'workspace probe rendered');
  return observedStore.workspace;
}

test('an older whole-workspace response cannot roll back a newer project revision or selection', async () => {
  await withDom(async () => {
    const initial = workspace('project-a', 1, 10);
    const older = deferred<MutationResponse>();
    const newer = deferred<MutationResponse>();
    const calls = new Map([
      ['/older', older],
      ['/newer', newer],
    ]);
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(PluginProvider, { sdk: sdkFor(initial, calls) as never }, createElement(WorkspaceProbe)));
      });
      assert.equal(currentWorkspace().projects[0]?.board.revision, 1);
      let olderInvoke!: Promise<MutationResponse | null>;
      let newerInvoke!: Promise<MutationResponse | null>;
      await act(async () => {
        assert.ok(observedStore);
        olderInvoke = observedStore.invoke<MutationResponse>('POST', '/older');
        newerInvoke = observedStore.invoke<MutationResponse>('POST', '/newer');
        await Promise.resolve();
      });
      await act(async () => {
        newer.resolve({ state: workspace('project-b', 3, 100) });
        await newerInvoke;
      });
      await act(async () => {
        older.resolve({ state: workspace('project-a', 2, 90) });
        await olderInvoke;
      });
      assert.equal(currentWorkspace().activeProjectId, 'project-b', 'older response cannot change the current project');
      assert.equal(currentWorkspace().projects[0]?.board.revision, 3, 'older response cannot lower a project revision');
      assert.equal(currentWorkspace().updatedAt, 100);
    } finally {
      act(() => root.unmount());
    }
  });
});

test('a failed move rolls back only its own optimistic revision, never a newer board', async () => {
  await withDom(async () => {
    const initial = workspace('project-a', 1, 10, true);
    const failedMove = deferred<MutationResponse>();
    const calls = new Map([['/tasks/KB-1/move', failedMove]]);
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(PluginProvider, { sdk: sdkFor(initial, calls) as never }, createElement(MutationProbe)));
      });
      assert.ok(observedMutations);
      let moving!: Promise<MutationResponse | null>;
      await act(async () => {
        assert.ok(observedMutations);
        moving = observedMutations.moveTask('KB-1', 'done');
        await Promise.resolve();
      });
      assert.equal(currentWorkspace().projects[0]?.board.revision, 2, 'move is optimistic');

      await act(async () => {
        observedStore?.setWorkspace(workspace('project-b', 3, 100, true));
        await Promise.resolve();
      });
      await act(async () => {
        failedMove.reject(new Error('synthetic transport failure'));
        await moving;
      });
      assert.equal(await moving, null);
      assert.equal(currentWorkspace().activeProjectId, 'project-b');
      assert.equal(currentWorkspace().projects[0]?.board.revision, 3, 'obsolete rollback preserves the newer board');
    } finally {
      act(() => root.unmount());
    }
  });
});

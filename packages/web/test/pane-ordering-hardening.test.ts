import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Pane, Session } from '@dirijen/web-sdk';
import type { PaneApi } from '@dirijen/web-sdk/client';
import { Window } from 'happy-dom';
import { act, createElement as h, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { usePaneManager } from '../src/client/hooks/use-pane-manager.ts';
import { openWorkspacePaneState, type PaneLayoutState } from '../src/client/thread/panes.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'Element',
  'Node',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const win = new Window({ url: 'http://example.com/' });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const descriptor = previous.get(key);
      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function session(id: string): Session {
  return {
    id,
    adapterId: 'demo',
    parentSessionId: null,
    cwd: '/workspace',
    workspaceId: 'ws_1',
    state: 'idle',
    seen: true,
    title: id,
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 1,
    updatedAt: 1,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'defer',
    preAuthorize: null,
  };
}

const SESSION_MAP = new Map([
  ['s1', session('s1')],
  ['s2', session('s2')],
]);

const INITIAL_PANE: Pane = {
  id: 'pane_1',
  name: 'Pair',
  sessionIds: ['s1', 's2'],
  createdAt: 1,
  settings: { template: 'columns-2', slots: ['s1', 's2'] },
};

interface Capture {
  readonly manager: ReturnType<typeof usePaneManager>;
  readonly panes: readonly Pane[];
  readonly layout: PaneLayoutState;
}

function PaneHarness({
  client,
  onCapture,
}: {
  readonly client: PaneApi;
  readonly onCapture: (value: Capture) => void;
}) {
  const [panes, setPanes] = useState<readonly Pane[]>([INITIAL_PANE]);
  const [layout, setLayout] = useState<PaneLayoutState>(() =>
    openWorkspacePaneState(INITIAL_PANE, new Set(SESSION_MAP.keys())),
  );
  const manager = usePaneManager({
    client,
    panes,
    paneSessions: layout.paneIds.flatMap((id) => {
      const found = SESSION_MAP.get(id);
      return found === undefined ? [] : [found];
    }),
    sessionById: SESSION_MAP,
    currentPaneState: layout,
    commitPaneState: setLayout,
    upsertPane: (next) => {
      setPanes((current) => current.map((pane) => (pane.id === next.id ? next : pane)));
    },
    removePane: (id) => {
      setPanes((current) => current.filter((pane) => pane.id !== id));
    },
  });
  useEffect(() => onCapture({ manager, panes, layout }));
  return null;
}

function paneClient(
  responses: Array<ReturnType<typeof deferred<Pane>>>,
  calls: Array<Parameters<PaneApi['updatePane']>>,
): PaneApi {
  let index = 0;
  return {
    panes: async () => [INITIAL_PANE],
    pane: async () => INITIAL_PANE,
    createPane: async () => INITIAL_PANE,
    updatePane: (id, body) => {
      calls.push([id, body]);
      const response = responses[index];
      index += 1;
      assert.ok(response !== undefined, 'every update has an injected response');
      return response.promise;
    },
    deletePane: async () => {},
  };
}

async function renderHarness(win: Window, client: PaneApi): Promise<{ current: () => Capture; root: Root }> {
  let capture: Capture | null = null;
  const host = win.document.createElement('div');
  const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
  await act(async () => {
    root.render(
      h(PaneHarness, {
        client,
        onCapture: (next) => {
          capture = next;
        },
      }),
    );
  });
  return {
    root,
    current: () => {
      assert.ok(capture !== null);
      return capture;
    },
  };
}

test('pane responses and rollbacks only publish for the latest per-pane local revision', async () => {
  await withDom(async (win) => {
    const responses = [deferred<Pane>(), deferred<Pane>(), deferred<Pane>()];
    const calls: Array<Parameters<PaneApi['updatePane']>> = [];
    const harness = await renderHarness(win, paneClient(responses, calls));
    try {
      await act(async () => {
        harness.current().manager.handleChangeTemplate('left-1-right-2');
        harness.current().manager.handleChangeSizes({ 'slot-0': 40 });
      });
      // Resize is debounced; reset it immediately to make the third revision.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 325));
        harness.current().manager.handleResetSizes();
      });
      assert.equal(calls.length, 3);

      const finalPane: Pane = {
        ...INITIAL_PANE,
        settings: { template: 'left-1-right-2', slots: ['s1', 's2'] },
      };
      responses[2]?.resolve(finalPane);
      await act(async () => {
        await responses[2]?.promise;
      });
      responses[0]?.resolve({ ...INITIAL_PANE, settings: { template: 'left-1-right-2' } });
      responses[1]?.reject(new Error('older resize failed'));
      await act(async () => {
        await Promise.allSettled([responses[0]?.promise, responses[1]?.promise]);
      });
      assert.deepEqual(
        harness.current().panes[0]?.settings,
        finalPane.settings,
        'late success/failure cannot regress final geometry',
      );
    } finally {
      await act(async () => harness.root.unmount());
    }
  });
});

test('close and unmount flush persist the actual latest local settings', async () => {
  await withDom(async (win) => {
    const responses = [deferred<Pane>(), deferred<Pane>()];
    const calls: Array<Parameters<PaneApi['updatePane']>> = [];
    const harness = await renderHarness(win, paneClient(responses, calls));
    await act(async () => {
      harness.current().manager.handleChangeSizes({ 'slot-0': 35 });
      harness.current().manager.handleClosePane('s2');
    });
    assert.equal(calls.length, 1, 'close supersedes the pending resize write');
    assert.deepEqual(calls[0]?.[1].sessionIds, ['s1']);
    assert.deepEqual(calls[0]?.[1].settings?.sizes, { 'slot-0': 35 }, 'close keeps the latest size edit');

    await act(async () => {
      harness.current().manager.handleChangeSizes({ 'slot-0': 65 });
    });
    await act(async () => harness.root.unmount());
    assert.equal(calls.length, 2, 'unmount flushes the latest debounced geometry');
    assert.deepEqual(calls[1]?.[1].sessionIds, ['s1']);
    assert.deepEqual(calls[1]?.[1].settings?.sizes, { 'slot-0': 65 });
  });
});

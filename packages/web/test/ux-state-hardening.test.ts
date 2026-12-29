import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GitPanelBlobOutcome, GitPanelScope } from '@dirijen/web-sdk';
import type { CoordinationRunSnapshot, CoordMessageDto } from '@dirijen/web-sdk/client';
import { Window } from 'happy-dom';
import { act, createElement as h, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { type CoordinationRunClient, CoordinationRunStore } from '../src/client/coordination/store.ts';
import type { ParsedPatchFile } from '../src/client/git/patch-parser.ts';
import {
  type UseDiffExpansionOptions,
  type useDiffExpansion,
  useDiffExpansionWithClient,
} from '../src/client/git/use-diff-expansion.ts';
import { createDraftSaveCoordinator } from '../src/client/hooks/draft-save-coordinator.ts';
import {
  createOwnedPluginCompletionProvider,
  type PluginCompletionSource,
} from '../src/client/hooks/plugin-completion-owner.ts';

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

const tick = async (ms = 0): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

test('draft writes preserve latest local order and tombstone an older in-flight save after submit', async () => {
  const responses: Array<ReturnType<typeof deferred<unknown>>> = [];
  const bodies: string[] = [];
  const coordinator = createDraftSaveCoordinator({
    delayMs: 2,
    save: (body) => {
      bodies.push(body.text);
      const response = deferred<unknown>();
      responses.push(response);
      return response.promise;
    },
    onError: () => {},
  });
  coordinator.schedule({ text: 'old', references: [] });
  await tick(5);
  coordinator.schedule({ text: 'discarded', references: [] });
  coordinator.schedule({ text: 'latest', references: [] });
  assert.deepEqual(bodies, ['old']);
  responses[0]?.resolve(undefined);
  await tick(5);
  assert.deepEqual(bodies, ['old', 'latest'], 'only the latest queued edit follows the first request');

  coordinator.clearAfterSubmit();
  responses[1]?.resolve(undefined);
  await tick(5);
  assert.deepEqual(
    bodies,
    ['old', 'latest', ''],
    'the submitted value cannot be recreated by an older write',
  );
  responses[2]?.resolve(undefined);
  coordinator.dispose();
});

test('draft save failures expose a current retry, never a stale failure', async () => {
  const responses: Array<ReturnType<typeof deferred<unknown>>> = [];
  const errors: unknown[] = [];
  const coordinator = createDraftSaveCoordinator({
    delayMs: 0,
    save: () => {
      const response = deferred<unknown>();
      responses.push(response);
      return response.promise;
    },
    onError: (error) => errors.push(error),
  });
  coordinator.schedule({ text: 'retry me', references: [] });
  await tick(2);
  responses[0]?.reject(new Error('offline'));
  await tick();
  assert.match(String(errors.at(-1)), /offline/);
  coordinator.retry();
  assert.equal(responses.length, 2);
  assert.equal(errors.at(-1), null, 'starting retry clears the previous failure');
  responses[1]?.resolve(undefined);
  await tick();
  assert.equal(errors.at(-1), null);
  coordinator.dispose();
});

function completionSource(pluginId: string, prefix: string): PluginCompletionSource {
  return {
    id: `${pluginId}:provider`,
    pluginId,
    provider: {
      id: `${pluginId}:provider`,
      label: pluginId,
      ariaLabel: pluginId,
      shortcutHint: 'Tab',
      keyOf: (item) => String(item),
      match: (text) => (text.startsWith(prefix) ? { start: 0, end: text.length, query: text } : null),
      loadItems: (match) =>
        prefix === 'a' && match.query === 'a' ? deferredA.promise : [`${pluginId}-item`],
      emptyMessage: () => pluginId,
      apply: (_item, _match, _text) => ({ text: pluginId, caret: pluginId.length }),
      renderItem: (item) => `${pluginId}:${String(item)}`,
    },
    renderItem: (item) => `${pluginId}:${String(item)}`,
  };
}

const deferredA = deferred<readonly unknown[]>();

test('plugin completion items keep plugin identity and old generations cannot apply through a new match', async () => {
  const provider = createOwnedPluginCompletionProvider([
    completionSource('plugin-a', 'a'),
    completionSource('plugin-b', 'b'),
  ]);
  const matchA = provider.match('a', 1);
  assert.ok(matchA !== null);
  const loadingA = provider.loadItems(matchA);
  assert.ok(loadingA instanceof Promise);

  const matchB = provider.match('b', 1);
  assert.ok(matchB !== null);
  const itemsB = provider.loadItems(matchB);
  assert.ok(!(itemsB instanceof Promise));
  const current = itemsB[0];
  assert.ok(current !== undefined);
  assert.deepEqual(provider.apply(current, matchB, 'b'), { text: 'plugin-b', caret: 8 });

  deferredA.resolve(['a-item']);
  const lateA = (await loadingA)[0];
  assert.ok(lateA !== undefined);
  assert.deepEqual(
    provider.apply(lateA, matchA, 'a'),
    { text: 'a', caret: 1 },
    'late A item is inert after B matched',
  );
  assert.equal(provider.renderItem(lateA), 'plugin-a:a-item', 'rendering still uses its original plugin');
  assert.match(provider.keyOf(lateA), /^plugin-a:plugin-a:provider:/);
});

function coordinationSnapshot(headSeq: number): CoordinationRunSnapshot {
  return {
    sessionId: 'ses_1',
    rootId: 'p_root',
    run: null,
    selfParticipant: null,
    participants: [],
    messages: [],
    stateEntries: [],
    events: [{ seq: headSeq, type: 'state.updated', rootId: 'p_root', data: {}, ts: headSeq }],
    headSeq,
    truncated: false,
    pendingAnswerCount: 0,
  };
}

const COORD_MESSAGE: CoordMessageDto = {
  id: 'msg_1',
  seq: 1,
  rootId: 'p_root',
  from: 'agent:p_root',
  to: 'agent:p_root',
  kind: 'notice',
  status: 'delivered',
  body: '',
  createdAt: 1,
  resolvedAt: null,
};

test('coordination refresh drains serially, discards superseded snapshots, and covers the latest request', async () => {
  const responses: Array<ReturnType<typeof deferred<CoordinationRunSnapshot>>> = [];
  let reads = 0;
  const client: CoordinationRunClient = {
    coordinationRun: () => {
      reads += 1;
      if (reads === 1) return Promise.resolve(coordinationSnapshot(1));
      const response = deferred<CoordinationRunSnapshot>();
      responses.push(response);
      return response.promise;
    },
    replyCoordinationMessage: async () => ({ message: COORD_MESSAGE }),
    sendCoordinationMessage: async () => ({ message: COORD_MESSAGE }),
    cancelCoordinationParticipant: async () => ({ participant: null }),
    integrateCoordinationParticipant: async () => ({ status: 'integrated' }),
    coordinationJournal: async () => ({ headSeq: 1, events: [], truncated: false }),
  };
  const store = new CoordinationRunStore({ sessionId: 'ses_1', client });
  await store.load();
  const first = store.refreshNow();
  const second = store.refreshNow();
  assert.equal(store.getState().refreshing, true);
  responses[0]?.resolve(coordinationSnapshot(10));
  await tick();
  assert.notEqual(store.getState().headSeq, 10, 'superseded snapshot never publishes');
  assert.equal(store.getState().refreshing, true, 'trailing request remains represented');
  responses[1]?.resolve(coordinationSnapshot(20));
  await Promise.all([first, second]);
  assert.equal(store.getState().headSeq, 20);
  assert.equal(store.getState().refreshing, false);
  assert.equal(reads, 3, 'initial read + first request + one trailing latest read');
  store.dispose();
});

const PATCH: ParsedPatchFile = {
  name: 'a.ts',
  hunks: [
    {
      index: 0,
      header: '@@ -2,1 +2,1 @@',
      deletionStart: 2,
      deletionCount: 1,
      additionStart: 2,
      additionCount: 1,
      collapsedBefore: 1,
      rows: [
        { key: 'del', kind: 'removed', marker: '−', oldLine: 2, newLine: null, text: 'second' },
        { key: 'add', kind: 'added', marker: '+', oldLine: null, newLine: 2, text: 'changed' },
      ],
    },
  ],
};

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

function DiffHarness({
  api,
  scope,
  onCapture,
}: {
  readonly api: UseDiffExpansionOptions['gitApi'];
  readonly scope: GitPanelScope;
  readonly onCapture: (value: ReturnType<typeof useDiffExpansion>) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const value = useDiffExpansionWithClient({
    filePath: 'a.ts',
    patch: PATCH,
    scope,
    effectiveView: 'unified',
    scrollRef,
    gitApi: api,
  });
  useEffect(() => onCapture(value));
  return null;
}

test('diff blob loads dedupe by identity and late sessions cannot replace current expansion', async () => {
  await withDom(async (win) => {
    const responses = Array.from({ length: 4 }, () => deferred<GitPanelBlobOutcome>());
    const calls: string[] = [];
    const api = {
      gitBlob: (sessionId: string, options: { side: 'old' | 'new' }) => {
        calls.push(`${sessionId}:${options.side}`);
        const response = responses[calls.length - 1];
        assert.ok(response !== undefined);
        return response.promise;
      },
    };
    let captured: ReturnType<typeof useDiffExpansion> | null = null;
    const current = (): ReturnType<typeof useDiffExpansion> => {
      assert.ok(captured !== null);
      return captured;
    };
    const capture = (value: ReturnType<typeof useDiffExpansion>) => {
      captured = value;
    };
    const root = createRoot(win.document.createElement('div') as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () =>
        root.render(
          h(DiffHarness, { api, scope: { sessionId: 'A', mode: 'uncommitted' }, onCapture: capture }),
        ),
      );
      await act(async () => {
        current().expand('above', 0, 1);
        current().expand('above', 0, 1);
      });
      assert.deepEqual(calls, ['A:old', 'A:new'], 'same pending identity downloads one pair');
      await act(async () =>
        root.render(
          h(DiffHarness, { api, scope: { sessionId: 'B', mode: 'uncommitted' }, onCapture: capture }),
        ),
      );
      await act(async () => current().expand('above', 0, 1));
      assert.deepEqual(calls, ['A:old', 'A:new', 'B:old', 'B:new']);
      responses[2]?.resolve({ state: 'ok', text: 'old-B-first\nold-B-second', truncated: false });
      responses[3]?.resolve({ state: 'ok', text: 'new-B-first\nnew-B-second', truncated: false });
      await act(async () => tick());
      assert.equal(current().sections[0]?.above[0]?.text, 'old-B-first');
      responses[0]?.resolve({ state: 'ok', text: 'old-A-first\nold-A-second', truncated: false });
      responses[1]?.resolve({ state: 'ok', text: 'new-A-first\nnew-A-second', truncated: false });
      await act(async () => tick());
      assert.equal(current().sections[0]?.above[0]?.text, 'old-B-first', 'late A pair is fenced out');
    } finally {
      await act(async () => root.unmount());
    }
  });
});

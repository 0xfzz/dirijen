/**
 * T09-03 contracts for the shared stream loader + canonical transcript store:
 * stale generation discard, buffered stream replay, lagged reload, load-older
 * and truncated-core backfill parity, optimistic updates, listener cleanup.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, StreamItem } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import type { EventHub } from '../src/client/hooks/event-hub.ts';
import {
  appendOptimisticUserMessage,
  type ThreadClient,
  type ThreadState,
  useThread,
} from '../src/client/hooks/use-thread.ts';
import { getThreadMessages, setThreadTranscript } from '../src/client/thread/thread-snapshot-store.ts';
import { useStreamLoader } from '../src/client/thread/use-stream-loader.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const previous: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const descriptor = previous[key];
      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
  });
}

const message = (id: string, seq: number, text = id, role: Message['role'] = 'user'): Message =>
  ({
    id,
    sessionId: 'ses_example',
    seq,
    at: seq,
    role,
    turnId: `turn_${seq}`,
    blocks: [{ type: 'text', text }],
  }) as Message;

interface Snapshot {
  readonly messages: Message[];
  readonly seq: number;
  readonly truncated?: boolean;
}

interface FakeHub {
  readonly hub: EventHub;
  readonly emit: (item: StreamItem) => void;
  readonly activeListenerCount: () => number;
}

function fakeHub(): FakeHub {
  const listeners = new Set<(item: StreamItem) => void>();
  return {
    hub: {
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      observeStatus: () => () => {},
      status: () => ({ connected: true, error: null, lastSeq: 0 }),
      recent: () => [],
      close: () => {
        listeners.clear();
      },
    },
    emit(item) {
      for (const listener of [...listeners]) listener(item);
    },
    activeListenerCount: () => listeners.size,
  };
}

interface FakeClientOptions {
  readonly snapshot: (id: string, call: number) => Promise<Snapshot>;
  readonly nativeHistory?: (
    id: string,
    opts: { cursor?: string | undefined },
  ) => Promise<{ messages: Message[]; nextCursor?: string | undefined }>;
}

function fakeClient(options: FakeClientOptions): {
  readonly client: ThreadClient;
  readonly snapshotCalls: string[];
  readonly nativeCalls: Array<{ id: string; cursor?: string | undefined }>;
} {
  const snapshotCalls: string[] = [];
  const nativeCalls: Array<{ id: string; cursor?: string | undefined }> = [];
  const client: ThreadClient = {
    messagesSnapshot: (id) => {
      snapshotCalls.push(id);
      return options.snapshot(id, snapshotCalls.length) as never;
    },
    nativeHistory: (id, opts) => {
      nativeCalls.push({ id, ...(opts?.cursor !== undefined ? { cursor: opts.cursor } : {}) });
      return (options.nativeHistory?.(id, opts ?? {}) ?? Promise.resolve({ messages: [] })) as never;
    },
  };
  return { client, snapshotCalls, nativeCalls };
}

interface ThreadHarnessProps {
  readonly client: ThreadClient;
  readonly hub: EventHub;
  readonly sessionId: string | null;
  readonly adopted?: boolean;
  readonly nativeHistory?: boolean;
}

function ThreadHarness({
  client,
  hub,
  sessionId,
  adopted = false,
  nativeHistory = false,
  onState,
}: ThreadHarnessProps & { readonly onState: (state: ThreadState) => void }) {
  const state = useThread(client, hub, sessionId, adopted, nativeHistory);
  onState(state);
  return null;
}

async function mountThread(
  win: Window,
  initial: ThreadHarnessProps,
): Promise<{
  readonly state: () => ThreadState;
  render: (props: ThreadHarnessProps) => Promise<void>;
  unmount: () => Promise<void>;
}> {
  let latest!: ThreadState;
  const onState = (next: ThreadState): void => {
    latest = next;
  };
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
  const render = async (props: ThreadHarnessProps): Promise<void> => {
    await act(async () => {
      root.render(h(ThreadHarness, { ...props, onState }));
    });
  };
  await render(initial);
  return {
    state: () => latest,
    render,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
    },
  };
}

function promptSubmitted(sessionId: string, seq: number, text: string): StreamItem {
  return {
    stream: 'runtime',
    seq,
    at: seq,
    sessionId,
    event: { type: 'prompt.submitted', sessionId, turnId: `turn_${seq}`, text },
  } as StreamItem;
}

function laggedItem(seq = 99): StreamItem {
  return {
    stream: 'runtime',
    seq,
    at: seq,
    event: { type: 'stream.lagged', fromSeq: 1, toSeq: seq, missed: seq - 1 },
  } as StreamItem;
}

interface LoaderProbeProps {
  readonly streamKey: string;
  readonly subscribe: (listener: (item: StreamItem) => void) => () => void;
  readonly load: (key: string) => Promise<string>;
  readonly apply: (key: string, value: string, buffered: readonly StreamItem[]) => 'commit' | 'reload';
}

function LoaderProbe({ streamKey, subscribe, load, apply }: LoaderProbeProps) {
  const state = useStreamLoader<string>({ key: streamKey, subscribe, load, apply });
  return h('div', null, state.loading ? 'loading' : state.error !== null ? `error:${state.error}` : 'idle');
}

test('useStreamLoader buffers items during load and delivers them to apply', async () => {
  await withDom(async (win) => {
    const load = deferred<string>();
    let listener: ((item: StreamItem) => void) | null = null;
    const unsubscribeCount = { value: 0 };
    const applied: Array<{ key: string; value: string; buffered: StreamItem[] }> = [];
    const loadKeys: string[] = [];

    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(LoaderProbe, {
            streamKey: 'ses_a',
            subscribe: (next) => {
              listener = next;
              return () => {
                unsubscribeCount.value += 1;
                listener = null;
              };
            },
            load: (key) => {
              loadKeys.push(key);
              return load.promise;
            },
            apply: (key, value, buffered) => {
              applied.push({ key, value, buffered: [...buffered] });
              return 'commit';
            },
          }),
        );
      });
      assert.deepEqual(loadKeys, ['ses_a']);
      assert.equal(host.textContent, 'loading');
      const item = promptSubmitted('ses_a', 2, 'while loading');
      await act(async () => {
        listener?.(item);
      });
      await act(async () => {
        load.resolve('snapshot-a');
      });
      await flushMicrotasks();
      assert.equal(applied.length, 1);
      assert.equal(applied[0]?.key, 'ses_a');
      assert.equal(applied[0]?.value, 'snapshot-a');
      assert.deepEqual(applied[0]?.buffered, [item]);
      assert.equal(host.textContent, 'idle');
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
    assert.equal(unsubscribeCount.value, 1, 'subscription cleaned up on unmount');
  });
});

test('useStreamLoader discards stale generations after a key switch and reload outcome', async () => {
  await withDom(async (win) => {
    const loads = new Map<string, Deferred<string>>();
    const loadKeys: string[] = [];
    const applied: string[] = [];

    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(LoaderProbe, {
            streamKey: 'ses_old',
            subscribe: () => () => {},
            load: (key) => {
              loadKeys.push(key);
              const pending = deferred<string>();
              loads.set(key, pending);
              return pending.promise;
            },
            apply: (key, value) => {
              applied.push(`${key}:${value}`);
              return 'commit';
            },
          }),
        );
      });
      await act(async () => {
        root.render(
          h(LoaderProbe, {
            streamKey: 'ses_new',
            subscribe: () => () => {},
            load: (key) => {
              loadKeys.push(key);
              const pending = deferred<string>();
              loads.set(key, pending);
              return pending.promise;
            },
            apply: (key, value) => {
              applied.push(`${key}:${value}`);
              return 'commit';
            },
          }),
        );
      });
      assert.deepEqual(loadKeys, ['ses_old', 'ses_new']);
      await act(async () => {
        loads.get('ses_new')?.resolve('fresh');
      });
      await flushMicrotasks();
      assert.deepEqual(applied, ['ses_new:fresh']);
      await act(async () => {
        loads.get('ses_old')?.resolve('stale');
      });
      await flushMicrotasks();
      assert.deepEqual(applied, ['ses_new:fresh'], 'old generation never commits');
      assert.equal(host.textContent, 'idle');
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});

test('useThread discards a stale snapshot after switching sessions and on refresh', async () => {
  await withDom(async (win) => {
    const hub = fakeHub();
    const pending = new Map<string, Deferred<Snapshot>>();
    const { client, snapshotCalls } = fakeClient({
      snapshot: (id) => {
        const next = deferred<Snapshot>();
        pending.set(id, next);
        return next.promise;
      },
    });

    const mounted = await mountThread(win, { client, hub: hub.hub, sessionId: 'ses_a' });
    try {
      assert.deepEqual(snapshotCalls, ['ses_a']);
      await mounted.render({ client, hub: hub.hub, sessionId: 'ses_b' });
      assert.deepEqual(snapshotCalls, ['ses_a', 'ses_b']);

      await act(async () => {
        pending.get('ses_b')?.resolve({ messages: [message('msg_b', 1, 'b')], seq: 1 });
      });
      await flushMicrotasks();
      assert.deepEqual(
        mounted.state().messages.map((item) => item.id),
        ['msg_b'],
      );

      await act(async () => {
        pending.get('ses_a')?.resolve({ messages: [message('msg_a', 1, 'a')], seq: 1 });
      });
      await flushMicrotasks();
      assert.deepEqual(
        mounted.state().messages.map((item) => item.id),
        ['msg_b'],
        'stale session response must not overwrite the active session',
      );
      assert.deepEqual(getThreadMessages('ses_a'), []);
    } finally {
      await mounted.unmount();
    }

    const calls = new Map<string, Deferred<Snapshot>>();
    const refreshClient = fakeClient({
      snapshot: (id, call) => {
        const next = deferred<Snapshot>();
        calls.set(`${id}:${call}`, next);
        return next.promise;
      },
    });
    const refreshed = await mountThread(win, {
      client: refreshClient.client,
      hub: fakeHub().hub,
      sessionId: 'ses_refresh',
    });
    try {
      await act(async () => {
        refreshed.state().refresh();
      });
      assert.deepEqual(refreshClient.snapshotCalls, ['ses_refresh', 'ses_refresh']);
      await act(async () => {
        calls.get('ses_refresh:1')?.resolve({ messages: [message('msg_stale', 1, 'stale')], seq: 1 });
      });
      await flushMicrotasks();
      assert.deepEqual(refreshed.state().messages, [], 'superseded refresh response ignored');
      await act(async () => {
        calls.get('ses_refresh:2')?.resolve({ messages: [message('msg_fresh', 2, 'fresh')], seq: 2 });
      });
      await flushMicrotasks();
      assert.deepEqual(
        refreshed.state().messages.map((item) => item.id),
        ['msg_fresh'],
      );
      assert.equal(refreshed.state().loading, false);
    } finally {
      await refreshed.unmount();
    }
  });
});

test('useThread buffers live items during load, drops duplicates by watermark, and reloads on lag', async () => {
  await withDom(async (win) => {
    const hub = fakeHub();
    const first = deferred<Snapshot>();
    let call = 0;
    const { client, snapshotCalls } = fakeClient({
      snapshot: () => {
        call += 1;
        if (call === 1) return first.promise;
        return Promise.resolve({ messages: [message('msg_after_lag', 8, 'after lag')], seq: 8 });
      },
    });
    const mounted = await mountThread(win, {
      client,
      hub: hub.hub,
      sessionId: 'ses_buffer',
    });
    try {
      await act(async () => {
        hub.emit(promptSubmitted('ses_buffer', 5, 'duplicate of snapshot watermark'));
        hub.emit(promptSubmitted('ses_buffer', 6, 'buffered prompt'));
        hub.emit(promptSubmitted('ses_other', 7, 'other session'));
      });
      await act(async () => {
        first.resolve({ messages: [message('msg_5', 5, 'snapshot base')], seq: 5 });
      });
      await flushMicrotasks();
      assert.deepEqual(
        mounted.state().messages.map((item) => item.id),
        ['msg_5', 'msg_6'],
        'only newer session items replay after the snapshot watermark',
      );
      assert.deepEqual(mounted.state().messages[1]?.blocks, [{ type: 'text', text: 'buffered prompt' }]);

      await act(async () => {
        hub.emit(laggedItem(10));
      });
      await flushMicrotasks();
      assert.deepEqual(snapshotCalls, ['ses_buffer', 'ses_buffer']);
      assert.deepEqual(
        mounted.state().messages.map((item) => item.id),
        ['msg_after_lag'],
      );
    } finally {
      await mounted.unmount();
    }
  });
});

test('useThread pages adopted native history and backfills a truncated core log once', async () => {
  await withDom(async (win) => {
    const hub = fakeHub();
    const historyPages = new Map<string | undefined, { messages: Message[]; nextCursor?: string }>();
    historyPages.set(undefined, { messages: [message('old_1', 1), message('old_2', 2)], nextCursor: 'c1' });
    historyPages.set('c1', { messages: [message('old_0', 0)] });
    const adoptedClient = fakeClient({
      snapshot: () => Promise.resolve({ messages: [message('core_5', 5, 'core')], seq: 5 }),
      nativeHistory: (_id, opts) => {
        const page = historyPages.get(opts.cursor);
        return Promise.resolve(page ?? { messages: [] });
      },
    });
    const adopted = await mountThread(win, {
      client: adoptedClient.client,
      hub: hub.hub,
      sessionId: 'ses_adopted',
      adopted: true,
      nativeHistory: true,
    });
    try {
      await flushMicrotasks();
      assert.deepEqual(adoptedClient.nativeCalls, [{ id: 'ses_adopted' }]);
      assert.deepEqual(
        adopted.state().messages.map((item) => item.id),
        ['old_1', 'old_2', 'core_5'],
      );
      assert.equal(adopted.state().hasOlder, true);
      await act(async () => {
        adopted.state().loadOlder();
      });
      await flushMicrotasks();
      assert.deepEqual(adoptedClient.nativeCalls, [
        { id: 'ses_adopted' },
        { id: 'ses_adopted', cursor: 'c1' },
      ]);
      assert.deepEqual(
        adopted.state().messages.map((item) => item.id),
        ['old_0', 'old_1', 'old_2', 'core_5'],
      );
      assert.equal(adopted.state().hasOlder, false);
    } finally {
      await adopted.unmount();
    }

    const truncatedHub = fakeHub();
    const truncatedClient = fakeClient({
      snapshot: () =>
        Promise.resolve({
          messages: [message('core_10', 10, 'core tail')],
          seq: 10,
          truncated: true,
        }),
      nativeHistory: () =>
        Promise.resolve({ messages: [message('native_8', 8, 'older page')], nextCursor: 'c1' }),
    });
    const truncated = await mountThread(win, {
      client: truncatedClient.client,
      hub: truncatedHub.hub,
      sessionId: 'ses_truncated',
      nativeHistory: true,
    });
    try {
      await flushMicrotasks();
      assert.equal(truncatedClient.nativeCalls.length, 1, 'truncated core triggers one backfill');
      assert.deepEqual(
        truncated.state().messages.map((item) => item.id),
        ['native_8', 'core_10'],
      );
      await act(async () => {
        truncatedHub.emit(promptSubmitted('ses_truncated', 11, 'next'));
      });
      await flushMicrotasks();
      assert.equal(truncatedClient.nativeCalls.length, 1, 'backfill is attempted once per session');
    } finally {
      await truncated.unmount();
    }
  });
});

test('useThread optimistic append/discard publish through the transcript store and clean up listeners', async () => {
  await withDom(async (win) => {
    const hub = fakeHub();
    const { client } = fakeClient({
      snapshot: () => Promise.resolve({ messages: [message('core_1', 1, 'core')], seq: 1 }),
    });
    const mounted = await mountThread(win, {
      client,
      hub: hub.hub,
      sessionId: 'ses_optimistic',
    });
    let listenersWithHook = 0;
    try {
      await flushMicrotasks();
      listenersWithHook = hub.activeListenerCount();
      const optimisticRef: {
        value: ReturnType<typeof appendOptimisticUserMessage> | null;
      } = { value: null };
      await act(async () => {
        optimisticRef.value = appendOptimisticUserMessage(hub.hub, 'ses_optimistic', 'draft in flight');
      });
      const optimistic = optimisticRef.value;
      assert.ok(optimistic !== null);
      assert.deepEqual(
        mounted.state().messages.map((item) => item.id),
        ['core_1', optimistic.id],
      );
      assert.deepEqual(
        getThreadMessages('ses_optimistic').map((item) => item.id),
        ['core_1', optimistic.id],
      );
      await act(async () => {
        optimistic.discard();
      });
      assert.deepEqual(
        mounted.state().messages.map((item) => item.id),
        ['core_1'],
      );
      assert.deepEqual(
        getThreadMessages('ses_optimistic').map((item) => item.id),
        ['core_1'],
      );

      await mounted.render({ client, hub: hub.hub, sessionId: 'ses_second' });
      assert.equal(
        hub.activeListenerCount(),
        listenersWithHook,
        'switching sessions swaps the hook listener without leaking the old one',
      );
    } finally {
      await mounted.unmount();
    }
    assert.ok(
      hub.activeListenerCount() < listenersWithHook,
      'unmount removes the hook listener (only the hub cache listener remains)',
    );
  });
});

test('transcript store composes older pages/core updates and keeps listener-protected sessions', async () => {
  const { getThreadTranscript } = await import('../src/client/thread/thread-snapshot-store.ts');
  const core = [message('core_2', 2, 'continue')];
  const older = [message('old_1', 1, 'earlier')];
  setThreadTranscript('ses_store', { core, older });
  assert.deepEqual(
    getThreadMessages('ses_store').map((item) => item.id),
    ['old_1', 'core_2'],
  );
  const nextCore = [message('core_3', 3, 'continue')];
  setThreadTranscript('ses_store', { core: nextCore });
  assert.deepEqual(
    getThreadTranscript('ses_store')?.older.map((item) => item.id),
    ['old_1'],
  );
  assert.deepEqual(
    getThreadMessages('ses_store').map((item) => item.id),
    ['old_1', 'core_3'],
  );
  setThreadTranscript('ses_store', { core: nextCore, older: [] });
  assert.deepEqual(
    getThreadMessages('ses_store').map((item) => item.id),
    ['core_3'],
  );
});

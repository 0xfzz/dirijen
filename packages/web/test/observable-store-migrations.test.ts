import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Pane, Session } from '@dirijen/web-sdk';
import { SessionsStore } from '../src/client/lib/sessions-store.ts';
import { createTypedSignal } from '../src/client/lib/typed-signal.ts';
import { TranscriptViewportStore } from '../src/client/thread/transcript-viewport-store.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { createPluginEventBus, type PluginStreamEvent } from '../src/server/plugins/events.ts';
import { createPaneEventBus, type DeliveredPaneEvent } from '../src/server/state/pane-events.ts';

test('plugin and pane event buses preserve dedupe, isolation, and cleanup parity', () => {
  const pluginBus = createPluginEventBus();
  const seenPlugin: string[] = [];
  const pluginListener = (event: PluginStreamEvent) => {
    seenPlugin.push(`${event.pluginId}:${event.type}:${event.sessionId ?? 'none'}`);
  };
  const offPluginA = pluginBus.subscribe(pluginListener);
  const offPluginB = pluginBus.subscribe(pluginListener);
  pluginBus.subscribe(() => {
    throw new Error('plugin boom');
  });
  const deliveredPlugin: PluginStreamEvent[] = [];
  pluginBus.subscribe((event) => deliveredPlugin.push(event));

  pluginBus.publish('plug', 't', { ok: true }, { sessionId: null });
  assert.deepEqual(seenPlugin, ['plug:t:none'], 'duplicate listener subscription is deduped');
  assert.equal(deliveredPlugin.length, 1);
  assert.equal(deliveredPlugin[0]?.sessionId, null);
  assert.equal(Object.hasOwn(deliveredPlugin[0] ?? {}, 'sessionId'), true);
  pluginBus.publish('plug', 't2', 1);
  assert.equal(Object.hasOwn(deliveredPlugin[1] ?? {}, 'sessionId'), false);
  assert.equal(seenPlugin.length, 2);

  offPluginA();
  offPluginA();
  offPluginB();
  pluginBus.publish('plug', 't3', 2);
  assert.equal(seenPlugin.length, 2);
  assert.equal(deliveredPlugin.length, 3);

  const paneBus = createPaneEventBus();
  const deliveredPane: DeliveredPaneEvent[] = [];
  const paneListener = (delivered: DeliveredPaneEvent) => {
    deliveredPane.push(delivered);
  };
  const offPaneA = paneBus.subscribe(paneListener);
  const offPaneB = paneBus.subscribe(paneListener);
  paneBus.subscribe(() => {
    throw new Error('pane boom');
  });
  let afterThrow = 0;
  paneBus.subscribe(() => {
    afterThrow += 1;
  });
  paneBus.publish({ type: 'pane.deleted', paneId: 'p1' });
  assert.equal(deliveredPane.length, 1, 'duplicate listener subscription is deduped');
  assert.equal(deliveredPane[0]?.paneId, 'p1');
  assert.equal(typeof deliveredPane[0]?.at, 'number');
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');

  offPaneA();
  offPaneA();
  offPaneB();
  paneBus.publish({ type: 'pane.created', pane: { id: 'p2' } as Pane });
  assert.equal(deliveredPane.length, 1);
  assert.equal(afterThrow, 2);
});

test('LogBuffer listener bus isolates failures, dedupes, and keeps entries', () => {
  const buffer = new LogBuffer(2);
  let listenerCalls = 0;
  const listener = () => {
    listenerCalls += 1;
  };
  const offA = buffer.subscribe(listener);
  const offB = buffer.subscribe(listener);
  buffer.subscribe(() => {
    throw new Error('log boom');
  });
  let afterThrow = 0;
  const offAfter = buffer.subscribe(() => {
    afterThrow += 1;
  });

  buffer.push({ source: 'web', level: 'info', message: 'one' });
  assert.equal(listenerCalls, 1, 'duplicate listener subscription is deduped');
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');
  offA();
  offA();
  offB();
  buffer.push({ source: 'web', level: 'info', message: 'two' });
  assert.equal(listenerCalls, 1);
  assert.equal(afterThrow, 2);
  assert.deepEqual(
    buffer.list().map((entry) => entry.message),
    ['one', 'two'],
  );
  offAfter();
});

test('typed signal uses shared bus semantics with dedupe and isolated failures', () => {
  const signal = createTypedSignal<string>();
  const seen: string[] = [];
  const listener = (value: string) => {
    seen.push(value);
  };
  const offA = signal.subscribe(listener);
  const offB = signal.subscribe(listener);
  signal.subscribe(() => {
    throw new Error('signal boom');
  });
  let afterThrow = 0;
  signal.subscribe(() => {
    afterThrow += 1;
  });

  signal.emit('a');
  assert.deepEqual(seen, ['a'], 'duplicate listener subscription is deduped');
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');
  offA();
  offA();
  offB();
  signal.emit('b');
  assert.deepEqual(seen, ['a']);
  assert.equal(afterThrow, 2);

  const selfRemoving = createTypedSignal<number>();
  const order: string[] = [];
  let unsubSelf = () => {};
  unsubSelf = selfRemoving.subscribe((value) => {
    order.push(`a:${value}`);
    if (value === 1) unsubSelf();
  });
  selfRemoving.subscribe((value) => order.push(`b:${value}`));
  selfRemoving.emit(1);
  selfRemoving.emit(2);
  assert.deepEqual(order, ['a:1', 'b:1', 'b:2']);
});

test('SessionsStore channel buses preserve dedupe, isolation, batch, and cleanup', () => {
  const session = (id: string, over: Partial<Session> = {}): Session =>
    ({
      id,
      workspaceId: 'ws',
      adapterId: 'harness',
      state: 'idle',
      seen: true,
      title: id,
      commands: [],
      availableModes: [],
      createdAt: 100,
      updatedAt: 100,
      ...over,
    }) as Session;
  const store = new SessionsStore();
  store.setAll([session('a'), session('b')]);

  const ticks = { list: 0, any: 0, a: 0, b: 0 };
  const listListener = () => {
    ticks.list += 1;
  };
  const anyListener = () => {
    ticks.any += 1;
  };
  const aListener = () => {
    ticks.a += 1;
  };
  const bListener = () => {
    ticks.b += 1;
  };
  const unsubListA = store.subscribe(listListener);
  const unsubListB = store.subscribe(listListener);
  const unsubAnyA = store.subscribeAnySession(anyListener);
  const unsubAnyB = store.subscribeAnySession(anyListener);
  const unsubAA = store.subscribeSession('a', aListener);
  const unsubAB = store.subscribeSession('a', aListener);
  const unsubBA = store.subscribeSession('b', bListener);
  const unsubBB = store.subscribeSession('b', bListener);
  let afterThrow = 0;
  const unsubThrow = store.subscribeSession('a', () => {
    throw new Error('session boom');
  });
  const unsubAfter = store.subscribeSession('a', () => {
    afterThrow += 1;
  });

  const a = store.get('a') as Session;
  assert.equal(store.patch('a', { ...a, title: 'a2' }), true);
  assert.equal(ticks.a, 1, 'duplicate per-session listener subscription is deduped');
  assert.equal(afterThrow, 1, 'throwing session listener does not block fan-out');
  assert.equal(ticks.b, 0);
  assert.equal(ticks.list, 0, 'content-only patch does not fire membership listeners');
  assert.equal(ticks.any, 1, 'duplicate any-session listener subscription is deduped');

  store.batch(() => {
    const current = store.get('a') as Session;
    store.patch('a', { ...current, updatedAt: 999 });
    store.patch('a', { ...(store.get('a') as Session), updatedAt: 1000 });
  });
  assert.equal(ticks.list, 1, 'batch coalesces list notifications');
  assert.equal(ticks.any, 2);
  assert.equal(ticks.a, 2);
  assert.equal(afterThrow, 2);
  assert.equal(store.getVersion('b'), 1);
  assert.equal(store.getVersion('missing'), 0);

  unsubListA();
  unsubListA();
  unsubListB();
  unsubAnyA();
  unsubAnyB();
  unsubAA();
  unsubAB();
  unsubBA();
  unsubBB();
  unsubThrow();
  unsubAfter();
  const untouched = store.get('b') as Session;
  store.patch('b', { ...untouched, title: 'b2' });
  const before = { ...ticks };
  store.remove('b');
  assert.deepEqual(ticks, before, 'unsubscribed listeners receive no later notifications');
  assert.equal(store.getVersion('b'), 0, 'removed session version is evicted');
});

test('TranscriptViewportStore keeps silent sync, dedupe, isolation, and snapshot parity', () => {
  const message = (id: string): Message =>
    ({
      id,
      sessionId: 'ses',
      seq: 1,
      at: 0,
      role: 'user',
      blocks: [{ type: 'text', text: id }],
    }) as Message;
  const store = new TranscriptViewportStore({ initialVisibleCount: 2 });
  let ticks = 0;
  const listener = () => {
    ticks += 1;
  };
  const offA = store.subscribe(listener);
  const offB = store.subscribe(listener);
  store.subscribe(() => {
    throw new Error('viewport boom');
  });
  let afterThrow = 0;
  const unsubAfter = store.subscribe(() => {
    afterThrow += 1;
  });

  store.syncInput({
    messages: [message('m1'), message('m2'), message('m3')],
    sessionId: 'ses',
    initialVisibleCount: 2,
  });
  assert.equal(ticks, 0, 'render-time sync updates the snapshot silently');
  assert.equal(afterThrow, 0);
  const synced = store.getSnapshot();
  assert.equal(synced.visibleLimit, 2);
  assert.equal(synced.hiddenCount, 1);

  store.setVisibleLimit(3);
  assert.equal(ticks, 1, 'duplicate listener subscription is deduped');
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');
  const changed = store.getSnapshot();
  assert.notEqual(changed, synced);
  assert.equal(changed.hiddenCount, 0);
  store.setVisibleLimit(3);
  assert.equal(ticks, 1, 'unchanged snapshot is a no-op');
  assert.equal(store.getSnapshot(), changed);

  offA();
  offA();
  offB();
  store.setPinned(false);
  assert.equal(ticks, 1);
  assert.equal(afterThrow, 2);
  assert.equal(store.getSnapshot().pinned, false);
  unsubAfter();
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEventBus, createObservableStore } from '../src/shared/observable-store.ts';

test('observable store versions effective changes and ignores equal snapshots', () => {
  const store = createObservableStore({ count: 0 });
  const seen: Array<{ count: number; version: number }> = [];
  const unsubscribe = store.subscribe((snapshot, version) => {
    seen.push({ count: snapshot.count, version });
  });

  assert.equal(store.getSnapshot().count, 0);
  assert.equal(store.getVersion(), 0);
  assert.equal(store.version, 0);
  assert.equal(store.set(store.getSnapshot()), false, 'same snapshot is a no-op');
  assert.equal(store.getVersion(), 0);
  assert.equal(seen.length, 0);

  assert.equal(store.set({ count: 1 }), true);
  assert.equal(store.getSnapshot().count, 1);
  assert.equal(store.getVersion(), 1);
  assert.equal(store.version, 1);
  assert.deepEqual(seen, [{ count: 1, version: 1 }]);

  assert.equal(store.set(store.getSnapshot()), false, 'default Object.is equality suppresses no-op');
  assert.equal(
    store.update((previous) => ({ count: previous.count + 1 })),
    true,
  );
  assert.equal(
    store.update((previous) => previous),
    false,
  );
  assert.deepEqual(seen, [
    { count: 1, version: 1 },
    { count: 2, version: 2 },
  ]);

  unsubscribe();
  assert.equal(store.set({ count: 3 }), true);
  assert.equal(store.getSnapshot().count, 3);
  assert.equal(store.getVersion(), 3);
  assert.equal(seen.length, 2, 'unsubscribed listener is not notified');
  assert.equal(store.listenerCount(), 0);
});

test('observable store supports custom equality and independent instances', () => {
  const equals = (a: { id: string }, b: { id: string }) => a.id === b.id;
  const first = createObservableStore({ id: 'a' }, { equals });
  const second = createObservableStore({ id: 'b' }, { equals });
  let firstTicks = 0;
  let secondTicks = 0;
  first.subscribe(() => {
    firstTicks += 1;
  });
  second.subscribe(() => {
    secondTicks += 1;
  });

  assert.equal(first.set({ id: 'a' }), false);
  assert.equal(first.set({ id: 'c' }), true);
  assert.equal(first.getVersion(), 1);
  assert.equal(second.getVersion(), 0);
  assert.equal(first.getSnapshot().id, 'c');
  assert.equal(second.getSnapshot().id, 'b');
  assert.equal(firstTicks, 1);
  assert.equal(secondTicks, 0);
});

test('observable store isolates listener errors and honors unsubscribe during dispatch', () => {
  const reported: Array<{ source: string; listenerIndex: number; version: number; message: string }> = [];
  const store = createObservableStore(0, {
    onListenerError: (error, info) => {
      reported.push({
        source: info.source,
        listenerIndex: info.listenerIndex,
        version: info.version,
        message: error instanceof Error ? error.message : String(error),
      });
    },
  });
  const calls: string[] = [];
  let unsubscribeSecond = () => {};
  store.subscribe(() => {
    calls.push('first');
    unsubscribeSecond();
  });
  unsubscribeSecond = store.subscribe(() => {
    calls.push('second');
  });
  store.subscribe(() => {
    calls.push('throwing');
    throw new Error('boom');
  });
  store.subscribe(() => {
    calls.push('last');
  });

  assert.equal(store.set(1), true);
  assert.deepEqual(calls, ['first', 'throwing', 'last'], 'listener unsubscribed mid-dispatch is skipped');
  assert.deepEqual(reported, [{ source: 'store', listenerIndex: 1, version: 1, message: 'boom' }]);
  assert.equal(store.getSnapshot(), 1);
  unsubscribeSecond();
  assert.equal(store.listenerCount(), 3, 'throwing listener remains subscribed until caller removes it');
});

test('a throwing listener error reporter never blocks fan-out', () => {
  const store = createObservableStore(
    { n: 0 },
    {
      onListenerError: () => {
        throw new Error('reporter failed');
      },
    },
  );
  const calls: number[] = [];
  store.subscribe(() => {
    calls.push(1);
    throw new Error('listener failed');
  });
  store.subscribe((value) => {
    calls.push(value.n);
  });

  assert.equal(store.set({ n: 7 }), true);
  assert.deepEqual(calls, [1, 7]);
});

test('unsubscribe functions are idempotent and dispose clears state', () => {
  const store = createObservableStore(0);
  let ticks = 0;
  const unsub = store.subscribe(() => {
    ticks += 1;
  });
  store.set(1);
  assert.equal(ticks, 1);
  unsub();
  unsub();
  assert.equal(store.listenerCount(), 0);

  const lateUnsub = store.subscribe(() => {
    ticks += 1;
  });
  assert.equal(store.listenerCount(), 1);
  store.dispose();
  store.dispose();
  assert.equal(store.disposed, true);
  assert.equal(store.listenerCount(), 0);
  assert.equal(store.set(2), false, 'disposed store ignores writes');
  assert.equal(store.getSnapshot(), 1);
  assert.equal(store.getVersion(), 1);
  assert.equal(ticks, 1);
  lateUnsub();
  lateUnsub();
  const afterDispose = store.subscribe(() => {
    ticks += 1;
  });
  afterDispose();
});

test('observable store and event bus support Set-style dedupe when requested', () => {
  const store = createObservableStore(0, { dedupe: true });
  let storeCalls = 0;
  const storeListener = () => {
    storeCalls += 1;
  };
  const unsubStoreA = store.subscribe(storeListener);
  const unsubStoreB = store.subscribe(storeListener);
  assert.equal(store.listenerCount(), 1, 'duplicate store subscription shares one slot');
  assert.equal(store.set(1), true);
  assert.equal(storeCalls, 1);
  unsubStoreA();
  unsubStoreA();
  assert.equal(store.listenerCount(), 0);
  assert.equal(store.set(2), true);
  assert.equal(storeCalls, 1);
  unsubStoreB();
  const duplicateStore = createObservableStore(0);
  let duplicateCalls = 0;
  const duplicateListener = () => {
    duplicateCalls += 1;
  };
  duplicateStore.subscribe(duplicateListener);
  duplicateStore.subscribe(duplicateListener);
  duplicateStore.set(1);
  assert.equal(duplicateCalls, 2, 'default keeps independent slots per subscribe call');

  const bus = createEventBus<string>({ dedupe: true });
  let busCalls = 0;
  const busListener = () => {
    busCalls += 1;
  };
  const unsubBusA = bus.subscribe(busListener);
  const unsubBusB = bus.subscribe(busListener);
  assert.equal(bus.listenerCount(), 1, 'duplicate bus subscription shares one slot');
  bus.publish('a');
  assert.equal(busCalls, 1);
  assert.equal(bus.getVersion(), 1);
  unsubBusA();
  unsubBusB();
  bus.publish('b');
  assert.equal(busCalls, 1);
  assert.equal(bus.listenerCount(), 0);
  assert.equal(bus.getVersion(), 2);
});

test('setSilent advances snapshot/version without notifying listeners', () => {
  const store = createObservableStore({ count: 0 });
  const seen: Array<{ count: number; version: number }> = [];
  store.subscribe((snapshot, version) => {
    seen.push({ count: snapshot.count, version });
  });

  const first = { count: 1 };
  assert.equal(store.setSilent(first), true);
  assert.equal(store.getSnapshot().count, 1);
  assert.equal(store.getVersion(), 1);
  assert.deepEqual(seen, []);
  assert.equal(store.setSilent(first), false, 'same-ref silent snapshot is a no-op');
  assert.equal(
    store.setSilent((previous) => ({ count: previous.count + 1 })),
    true,
  );
  assert.equal(store.getVersion(), 2);
  assert.equal(store.getSnapshot().count, 2);
  assert.deepEqual(seen, [], 'silent updates never notify');
  assert.equal(store.set({ count: 3 }), true);
  assert.deepEqual(seen, [{ count: 3, version: 3 }]);

  store.dispose();
  assert.equal(store.setSilent({ count: 9 }), false, 'disposed store ignores silent writes');
  assert.equal(store.getSnapshot().count, 3);
  assert.equal(store.getVersion(), 3);
});

test('event bus fans out in subscription order with version, isolation, and cleanup', () => {
  const reported: Array<{ source: string; listenerIndex: number; version: number }> = [];
  const bus = createEventBus<{ readonly kind: string }>({
    onListenerError: (_error, info) => {
      reported.push({
        source: info.source,
        listenerIndex: info.listenerIndex,
        version: info.version,
      });
    },
  });
  const seen: string[] = [];
  const unsubFirst = bus.subscribe((event, version) => {
    seen.push(`${event.kind}:${version}`);
  });
  bus.subscribe(() => {
    throw new Error('bus listener failed');
  });
  bus.subscribe((event, version) => {
    seen.push(`last:${event.kind}:${version}`);
  });

  bus.publish({ kind: 'a' });
  assert.equal(bus.version, 1);
  assert.equal(bus.getVersion(), 1);
  assert.deepEqual(seen, ['a:1', 'last:a:1']);
  assert.deepEqual(reported, [{ source: 'bus', listenerIndex: 1, version: 1 }]);

  unsubFirst();
  unsubFirst();
  bus.publish({ kind: 'b' });
  assert.deepEqual(seen, ['a:1', 'last:a:1', 'last:b:2']);
  assert.equal(bus.listenerCount(), 2);

  bus.dispose();
  bus.dispose();
  assert.equal(bus.disposed, true);
  assert.equal(bus.listenerCount(), 0);
  bus.publish({ kind: 'c' });
  assert.equal(bus.getVersion(), 2, 'disposed bus ignores publishes');
  const noopUnsub = bus.subscribe(() => {
    seen.push('never');
  });
  noopUnsub();
  assert.deepEqual(seen, ['a:1', 'last:a:1', 'last:b:2']);
});

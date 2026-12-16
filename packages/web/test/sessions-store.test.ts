/**
 * `SessionsStore` (roadmap 1.4.2): patching one session must be O(1) and
 * isolated — a `usage`/`quota`-style content patch for session B must not
 * fire session A's listeners, must not change A's object ref, and must not
 * fire list/membership listeners, while an order-affecting patch (new
 * `updatedAt`, archive toggle) must.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '@dirijen/web-sdk';
import { SessionsStore } from '../src/client/lib/sessions-store.ts';

function session(id: string, over: Partial<Session> = {}): Session {
  return {
    id,
    workspaceId: 'ws-example',
    adapterId: 'harness-example',
    state: 'idle',
    seen: true,
    title: `Session ${id}`,
    commands: [],
    availableModes: [],
    createdAt: 100,
    updatedAt: 100,
    ...over,
  } as Session;
}

test('setAll partitions live/archived newest-first and keeps server order for the list snapshot', () => {
  const store = new SessionsStore();
  const a = session('a', { updatedAt: 300 });
  const b = session('b', { updatedAt: 100 });
  const c = session('c', { updatedAt: 200, archived: true });
  store.setAll([b, a, c]);

  assert.deepEqual(
    store.getSnapshot().map((s) => s.id),
    ['b', 'a', 'c'],
    'list snapshot preserves the given order',
  );
  assert.deepEqual(
    store.getLiveSnapshot().map((s) => s.id),
    ['a', 'b'],
    'live partition is newest first',
  );
  assert.deepEqual(
    store.getArchivedSnapshot().map((s) => s.id),
    ['c'],
  );
  assert.deepEqual([...store.getIdsSnapshot()], ['b', 'a', 'c']);
  assert.equal(store.size, 3);
});

test('snapshot refs are cached until a mutation, then rebuilt once', () => {
  const store = new SessionsStore();
  store.setAll([session('a'), session('b')]);

  const list1 = store.getSnapshot();
  assert.equal(store.getSnapshot(), list1);
  const partitions1 = store.getPartitionsSnapshot();
  assert.equal(store.getPartitionsSnapshot(), partitions1);
  const ids1 = store.getIdsSnapshot();
  assert.equal(store.getIdsSnapshot(), ids1);

  // A content-only patch invalidates list/partitions lazily, but the ids
  // (membership) snapshot ref is untouched.
  const b = store.get('b') as Session;
  store.patch('b', { ...b, usage: { contextTokens: 42 } as NonNullable<Session['usage']> });
  assert.equal(store.getIdsSnapshot(), ids1, 'membership snapshot survives a content patch');
  const list2 = store.getSnapshot();
  assert.notEqual(list2, list1);
  assert.equal(store.getSnapshot(), list2, 'rebuilt snapshot caches again');
});

test('patch isolation: patching B leaves A untouched and fires only B listeners', () => {
  const store = new SessionsStore();
  const a = session('a', { updatedAt: 300 });
  const b = session('b', { updatedAt: 200 });
  store.setAll([a, b]);

  let aCalls = 0;
  let bCalls = 0;
  let listCalls = 0;
  let anyCalls = 0;
  store.subscribeSession('a', () => {
    aCalls += 1;
  });
  store.subscribeSession('b', () => {
    bCalls += 1;
  });
  store.subscribe(() => {
    listCalls += 1;
  });
  store.subscribeAnySession(() => {
    anyCalls += 1;
  });

  const versionA = store.getVersion('a');
  const versionB = store.getVersion('b');
  const listBefore = store.getSnapshot();

  // usage-style patch: same updatedAt/archived, new usage object.
  const patchedB: Session = {
    ...b,
    usage: { contextTokens: 1234, contextWindow: 200_000 } as NonNullable<Session['usage']>,
  };
  assert.equal(store.patch('b', patchedB), true);

  assert.equal(aCalls, 0, "A's per-session listener must not fire for B's patch");
  assert.equal(bCalls, 1);
  assert.equal(listCalls, 0, 'content-only patch must not fire list listeners');
  assert.equal(anyCalls, 1, 'the root bridge still hears any content change');
  assert.equal(store.get('a'), a, "A's session object ref is unchanged");
  assert.equal(store.get('b'), patchedB);
  assert.equal(store.getVersion('a'), versionA);
  assert.equal(store.getVersion('b'), versionB + 1);

  const listAfter = store.getSnapshot();
  assert.equal(listAfter[0], listBefore[0], "A's slot in a fresh list snapshot is the same ref");
  assert.equal(listAfter[1], patchedB);
  assert.equal(
    store.getLiveSnapshot().find((s) => s.id === 'a'),
    a,
    'partition snapshot keeps A object identity',
  );
});

test('patch with the same ref (or unknown id) is a no-op', () => {
  const store = new SessionsStore();
  const a = session('a');
  store.setAll([a]);
  let calls = 0;
  store.subscribeSession('a', () => {
    calls += 1;
  });
  const version = store.getVersion('a');
  const snapshot = store.getSnapshot();

  assert.equal(store.patch('a', a), false);
  assert.equal(store.patch('missing', session('missing')), false);
  assert.equal(calls, 0);
  assert.equal(store.getVersion('a'), version);
  assert.equal(store.getSnapshot(), snapshot);
});

test('an order-affecting patch notifies list listeners and re-sorts partitions', () => {
  const store = new SessionsStore();
  store.setAll([session('a', { updatedAt: 100 }), session('b', { updatedAt: 200 })]);
  let listCalls = 0;
  store.subscribe(() => {
    listCalls += 1;
  });

  const a = store.get('a') as Session;
  assert.equal(store.patch('a', { ...a, state: 'working', updatedAt: 999 } as Session), true);
  assert.equal(listCalls, 1, 'updatedAt change is a list-order change');
  assert.deepEqual(
    store.getLiveSnapshot().map((s) => s.id),
    ['a', 'b'],
  );

  const b = store.get('b') as Session;
  assert.equal(store.patch('b', { ...b, archived: true }), true);
  assert.equal(listCalls, 2, 'archive toggle moves partitions');
  assert.deepEqual(
    store.getLiveSnapshot().map((s) => s.id),
    ['a'],
  );
  assert.deepEqual(
    store.getArchivedSnapshot().map((s) => s.id),
    ['b'],
  );
});

test('upsert prepends new sessions and drops stale snapshots', () => {
  const store = new SessionsStore();
  const a = session('a', { updatedAt: 500 });
  store.setAll([a]);

  // Stale guard: a pre-patch snapshot must not regress the live one.
  assert.equal(store.upsert(session('a', { updatedAt: 100, state: 'idle' })), false);
  assert.equal(store.get('a'), a);

  const fresh = session('z', { updatedAt: 900 });
  assert.equal(store.upsert(fresh), true);
  assert.equal(store.getSnapshot()[0], fresh, 'new sessions prepend (old upsertSession order)');
  assert.equal(store.upsert(fresh), false, 'same ref upsert is a no-op');
});

test('remove and removeWhere fire per-session + list listeners once each', () => {
  const store = new SessionsStore();
  store.setAll([
    session('a', { workspaceId: 'ws-1' }),
    session('b', { workspaceId: 'ws-2' }),
    session('c', { workspaceId: 'ws-2' }),
  ]);
  const fired: string[] = [];
  store.subscribeSession('b', () => fired.push('b'));
  store.subscribeSession('c', () => fired.push('c'));
  let listCalls = 0;
  store.subscribe(() => {
    listCalls += 1;
  });

  assert.equal(
    store.removeWhere((s) => s.workspaceId === 'ws-2'),
    2,
  );
  assert.deepEqual(fired.sort(), ['b', 'c']);
  assert.equal(listCalls, 1, 'batch removal notifies list listeners once');
  assert.equal(store.has('b'), false);
  assert.equal(store.getVersion('b'), 0);
  assert.deepEqual(
    store.getSnapshot().map((s) => s.id),
    ['a'],
  );

  assert.equal(store.remove('missing'), false);
  assert.equal(store.remove('a'), true);
  assert.equal(store.size, 0);
});

test('batch coalesces a burst of patches into one notification per channel', () => {
  const store = new SessionsStore();
  store.setAll([session('a'), session('b')]);
  let aCalls = 0;
  let bCalls = 0;
  let listCalls = 0;
  let anyCalls = 0;
  store.subscribeSession('a', () => {
    aCalls += 1;
  });
  store.subscribeSession('b', () => {
    bCalls += 1;
  });
  store.subscribe(() => {
    listCalls += 1;
  });
  store.subscribeAnySession(() => {
    anyCalls += 1;
  });

  store.batch(() => {
    store.patch('a', { ...(store.get('a') as Session), title: 'a2' });
    store.patch('a', { ...(store.get('a') as Session), title: 'a3' });
    assert.equal(aCalls, 0, 'no delivery while the batch is open');
    assert.equal(store.get('a')?.title, 'a3', 'reads inside the batch already see fresh state');
    store.batch(() => {
      store.patch('b', { ...(store.get('b') as Session), updatedAt: 999 });
    });
    assert.equal(listCalls, 0, 'nested batches flush only at the outermost end');
  });

  assert.equal(aCalls, 1, 'two patches to A coalesce into one per-session notification');
  assert.equal(bCalls, 1);
  assert.equal(anyCalls, 1);
  assert.equal(listCalls, 1, "B's updatedAt change marks the list channel once");
});

test('unsubscribe stops notifications; setAll notifies changed ids only', () => {
  const store = new SessionsStore();
  const a = session('a');
  const b = session('b');
  store.setAll([a, b]);

  let aCalls = 0;
  const off = store.subscribeSession('a', () => {
    aCalls += 1;
  });
  off();
  store.patch('a', { ...a, title: 'renamed' });
  assert.equal(aCalls, 0, 'unsubscribed listener never fires');

  const fired: string[] = [];
  store.subscribeSession('a', () => fired.push('a'));
  store.subscribeSession('b', () => fired.push('b'));
  store.subscribeSession('c', () => fired.push('c'));
  // Same refs for a (well, b unchanged) — only changed/added/removed ids fire.
  store.setAll([store.get('a') as Session, b, session('c')]);
  assert.deepEqual(fired, ['c'], 'unchanged refs do not re-notify on setAll');
});

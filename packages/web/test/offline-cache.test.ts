import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  clearShellOfflineCache,
  clearShellOfflineCaches,
  currentShellOfflineCacheScope,
  MemoryStorageAdapter,
  OFFLINE_CACHE_DEFAULT_MAX_BYTES,
  OFFLINE_CACHE_SCHEMA_VERSION,
  OfflineCache,
  offlineCacheScopeForSessionId,
  rotateShellOfflineCacheScope,
  setShellOfflineCacheScope,
  setShellOfflineCacheScopeForSession,
  shellOfflineCache,
  shellOfflineCacheScopes,
} from '../src/client/lib/offline-cache.ts';

describe('OfflineCache', () => {
  test('round-trips a value within its scope', async () => {
    const cache = new OfflineCache(new MemoryStorageAdapter(), { scope: 'user-a' });
    assert.equal(await cache.set('sessions', [{ id: 'ses_1' }]), true);
    assert.deepEqual(await cache.get('sessions'), [{ id: 'ses_1' }]);
    assert.equal(cache.size, 1);
  });

  test('scopes are isolated and clear() only drops its own scope', async () => {
    const storage = new MemoryStorageAdapter();
    const a = new OfflineCache(storage, { scope: 'user-a' });
    const b = new OfflineCache(storage, { scope: 'user-b' });
    await a.set('sessions', [1]);
    await b.set('sessions', [2]);
    assert.deepEqual(await b.get('sessions'), [2]);
    await a.clear();
    assert.equal(await a.get('sessions'), undefined);
    assert.deepEqual(await b.get('sessions'), [2]);
  });

  test('malformed envelopes and wrong data shapes are rejected and purged', async () => {
    const storage = new MemoryStorageAdapter();
    const cache = new OfflineCache(storage, { scope: 'user-a' });

    await storage.set('user-a:bad-json', '{not-json');
    assert.equal(await cache.get('bad-json'), undefined);
    assert.equal(await storage.get('user-a:bad-json'), undefined);

    await storage.set(
      'user-a:scalar',
      JSON.stringify({ v: OFFLINE_CACHE_SCHEMA_VERSION, scope: 'user-a', savedAt: 1, data: 42 }),
    );
    assert.equal(await cache.get('scalar'), 42);

    await cache.set('wrong-shape', { rows: 'not-array' });
    const decodeRows = (value: unknown): { readonly rows: readonly number[] } => {
      if (typeof value !== 'object' || value === null || Array.isArray(value))
        throw new Error('expected object');
      const rows = Reflect.get(value, 'rows');
      if (!Array.isArray(rows) || !rows.every((row) => typeof row === 'number')) throw new Error('bad rows');
      return { rows };
    };
    assert.equal(await cache.get('wrong-shape', decodeRows), undefined);
    assert.equal(await storage.get('user-a:wrong-shape'), undefined);

    await cache.set('valid-shape', { rows: [1, 2] });
    assert.deepEqual(await cache.get('valid-shape', decodeRows), { rows: [1, 2] });
    assert.deepEqual(await cache.get('valid-shape'), { rows: [1, 2] });
  });

  test('schema version mismatch is a miss and purges the entry', async () => {
    const storage = new MemoryStorageAdapter();
    const v1 = new OfflineCache(storage, { scope: 'user-a', version: 1 });
    await v1.set('sessions', [1]);
    const v2 = new OfflineCache(storage, { scope: 'user-a', version: 2 });
    assert.equal(await v2.get('sessions'), undefined);
    assert.equal(await storage.get('user-a:sessions'), undefined);
  });

  test('evicts oldest entries beyond the entry cap (LRU on access)', async () => {
    const cache = new OfflineCache(new MemoryStorageAdapter(), {
      scope: 'user-a',
      maxEntries: 2,
    });
    await cache.set('a', 1);
    await cache.set('b', 2);
    assert.equal(await cache.get('a'), 1); // touch: 'a' becomes newest
    await cache.set('c', 3); // evicts 'b'
    assert.equal(cache.size, 2);
    assert.equal(await cache.get('b'), undefined);
    assert.equal(await cache.get('a'), 1);
    assert.equal(await cache.get('c'), 3);
  });

  test('evicts by byte cap and refuses a single oversize value', async () => {
    const cache = new OfflineCache(new MemoryStorageAdapter(), {
      scope: 'user-a',
      maxBytes: 200,
    });
    assert.equal(await cache.set('big', 'x'.repeat(500)), false);
    assert.equal(await cache.get('big'), undefined);
    await cache.set('one', 'a'.repeat(80));
    await cache.set('two', 'b'.repeat(80));
    assert.equal(cache.size, 1);
    assert.equal(await cache.get('two'), 'b'.repeat(80));
  });

  test('storage failures degrade to misses instead of throwing', async () => {
    const storage = new MemoryStorageAdapter();
    storage.get = () => Promise.reject(new Error('idb down'));
    const cache = new OfflineCache(storage, { scope: 'user-a' });
    assert.equal(await cache.get('sessions'), undefined);
  });

  test('default byte cap is the documented 5 MiB bound', () => {
    assert.equal(OFFLINE_CACHE_DEFAULT_MAX_BYTES, 5 * 1024 * 1024);
  });

  test('hydrates persisted entries so caps apply across instances (reload)', async () => {
    const storage = new MemoryStorageAdapter();
    const first = new OfflineCache(storage, { scope: 'user-a', maxEntries: 2 });
    await first.set('a', 1);
    await first.set('b', 2);

    // A fresh instance (next page load) starts with an empty index; hydration
    // must count the persisted rows toward the cap before evicting.
    const second = new OfflineCache(storage, { scope: 'user-a', maxEntries: 2 });
    assert.equal(await second.get('a'), 1); // hydrates a+b; touching a makes it newest
    await second.set('c', 3); // evicts oldest persisted entry: b
    assert.equal(second.size, 2);
    assert.equal(await second.get('b'), undefined);
    assert.equal(await second.get('a'), 1);
    assert.equal(await second.get('c'), 3);
  });

  test('hydration prunes persisted entries beyond a smaller cap', async () => {
    const storage = new MemoryStorageAdapter();
    const generous = new OfflineCache(storage, { scope: 'user-a', maxEntries: 10 });
    await generous.set('a', 1);
    await generous.set('b', 2);
    await generous.set('c', 3);

    const tight = new OfflineCache(storage, { scope: 'user-a', maxEntries: 2 });
    assert.equal(await tight.get('c'), 3); // hydration evicts oldest (a) down to the cap
    assert.equal(tight.size, 2);
    assert.equal(await tight.get('a'), undefined);
    assert.equal(await storage.get('user-a:a'), undefined);
    assert.equal(await tight.get('b'), 2);
  });

  test('set() persistence failure leaves the index unchanged (rollback)', async () => {
    const storage = new MemoryStorageAdapter();
    const cache = new OfflineCache(storage, { scope: 'user-a', maxEntries: 2 });
    await cache.set('a', 1);
    await cache.set('b', 2);

    storage.set = () => Promise.reject(new Error('idb down'));
    assert.equal(await cache.set('c', 3), false);
    // The would-be eviction of 'a' must be rolled back too: index and storage
    // still hold exactly a+b, and 'c' was never claimed.
    assert.equal(cache.size, 2);
    assert.notEqual(await storage.get('user-a:a'), undefined);
    assert.equal(await cache.get('a'), 1);
    assert.equal(await cache.get('b'), 2);
    assert.equal(await cache.get('c'), undefined);
    assert.equal(cache.size, 2);
  });

  test('hanging storage operations time out instead of hanging', async () => {
    const storage = new MemoryStorageAdapter();
    storage.get = () => new Promise<string | undefined>(() => {});
    const cache = new OfflineCache(storage, { scope: 'user-a', timeoutMs: 20 });
    // Ref'd keep-alive: the cache's own timer is unref'd where supported.
    const keepAlive = setTimeout(() => {}, 1000);
    const started = Date.now();
    try {
      assert.equal(await cache.get('sessions'), undefined);
    } finally {
      clearTimeout(keepAlive);
    }
    assert.ok(Date.now() - started < 1000, 'get must settle at the storage timeout');
  });

  test('hanging hydration and persistence time out (miss / false)', async () => {
    const storage = new MemoryStorageAdapter();
    storage.keysWithPrefix = () => new Promise<readonly string[]>(() => {});
    storage.set = () => new Promise<void>(() => {});
    const cache = new OfflineCache(storage, { scope: 'user-a', timeoutMs: 20 });
    const keepAlive = setTimeout(() => {}, 1000);
    const started = Date.now();
    try {
      // Hydration times out (miss), then the persist times out (false) with
      // the index untouched.
      assert.equal(await cache.set('sessions', [1]), false);
      assert.equal(cache.size, 0);
      assert.equal(await cache.get('sessions'), undefined);
    } finally {
      clearTimeout(keepAlive);
    }
    assert.ok(Date.now() - started < 1000, 'set/get must settle at the storage timeout');
  });

  test('shell cache is per-user scoped with a backward-compatible default', async () => {
    const userA = shellOfflineCache('user-a-shell-test');
    const userB = shellOfflineCache('user-b-shell-test');
    const legacy = shellOfflineCache();
    try {
      assert.equal(shellOfflineCache('user-a-shell-test'), userA);
      assert.notEqual(userA, userB);
      assert.equal(legacy, shellOfflineCache('shell'));

      await userA.set('boot', { rows: [1] });
      assert.deepEqual(await userA.get('boot'), { rows: [1] });
      assert.equal(await userB.get('boot'), undefined);
      assert.equal(await legacy.get('boot'), undefined);

      assert.equal(setShellOfflineCacheScope('user-a-shell-test'), 'user-a-shell-test');
      assert.equal(shellOfflineCache(), userA);

      await clearShellOfflineCache('user-a-shell-test');
      assert.equal(await userA.get('boot'), undefined);
    } finally {
      setShellOfflineCacheScope(null);
      await clearShellOfflineCache('user-a-shell-test');
      await clearShellOfflineCache('user-b-shell-test');
    }
    assert.equal(shellOfflineCache(), legacy);
  });

  test('hydration evicts by savedAt recency, not key enumeration order', async () => {
    const storage = new MemoryStorageAdapter();
    const envelope = (savedAt: number, data: string): string =>
      JSON.stringify({ v: OFFLINE_CACHE_SCHEMA_VERSION, scope: 'user-recency', savedAt, data });
    // Storage enumerates 'newer' first: enumeration-order (lexicographic)
    // eviction would wrongly drop it; savedAt order must evict 'older'.
    await storage.set('user-recency:newer', envelope(2000, 'newer'));
    await storage.set('user-recency:older', envelope(1000, 'older'));

    const cache = new OfflineCache(storage, { scope: 'user-recency', maxEntries: 1 });
    assert.equal(await cache.get('newer'), 'newer'); // hydration already evicted savedAt=1000
    assert.equal(cache.size, 1);
    assert.equal(await cache.get('older'), undefined);
    assert.equal(await storage.get('user-recency:older'), undefined);
  });

  test('a failing clear tombstones the scope: stale rows stay unreadable (fail-closed)', async () => {
    const storage = new MemoryStorageAdapter();
    const cache = new OfflineCache(storage, { scope: 'user-clear-fail' });
    await cache.set('boot', { rows: ['secret-a'] });

    storage.delete = () => Promise.reject(new Error('idb down'));
    await cache.clear();

    // The persisted row survived (deletion failed) — isolation must come
    // from the tombstone, not from the delete having worked.
    assert.notEqual(await storage.get('user-clear-fail:boot'), undefined);
    assert.equal(cache.size, 0);
    assert.equal(await cache.get('boot'), undefined);

    // A fresh instance (reload) adopts the tombstone and cannot resurrect it.
    const reloaded = new OfflineCache(storage, { scope: 'user-clear-fail' });
    assert.equal(await reloaded.get('boot'), undefined);

    // The next identity reads only its own scope.
    const nextIdentity = new OfflineCache(storage, { scope: 'user-clear-fail-next' });
    assert.equal(await nextIdentity.get('boot'), undefined);

    // The tombstoned cache stays usable for fresh writes under the new epoch.
    assert.equal(await cache.set('boot', { rows: ['fresh'] }), true);
    assert.deepEqual(await cache.get('boot'), { rows: ['fresh'] });
  });

  test('a hanging clear times out bounded and still tombstones', async () => {
    const storage = new MemoryStorageAdapter();
    const cache = new OfflineCache(storage, { scope: 'user-clear-hang', timeoutMs: 20 });
    await cache.set('boot', { rows: ['secret-a'] });

    const originalKeys = storage.keysWithPrefix.bind(storage);
    storage.keysWithPrefix = () => new Promise<readonly string[]>(() => {});
    const keepAlive = setTimeout(() => {}, 1000);
    const started = Date.now();
    try {
      await cache.clear();
    } finally {
      clearTimeout(keepAlive);
    }
    assert.ok(Date.now() - started < 1000, 'clear must settle at the storage timeout');
    assert.equal(cache.size, 0);
    assert.equal(await cache.get('boot'), undefined);

    // With listing restored, neither this instance nor a reloaded one can
    // read the orphaned rows back.
    storage.keysWithPrefix = originalKeys;
    assert.equal(await cache.get('boot'), undefined);
    const reloaded = new OfflineCache(storage, { scope: 'user-clear-hang', timeoutMs: 20 });
    assert.equal(await reloaded.get('boot'), undefined);
    const nextIdentity = new OfflineCache(storage, { scope: 'user-clear-hang-next' });
    assert.equal(await nextIdentity.get('boot'), undefined);
  });

  test('session-scoped shell wiring isolates identities and rotates generations', async () => {
    assert.equal(offlineCacheScopeForSessionId('session-a-synthetic'), 'session:session-a-synthetic');
    assert.equal(offlineCacheScopeForSessionId('  '), null);
    assert.equal(offlineCacheScopeForSessionId(null), null);
    assert.equal(offlineCacheScopeForSessionId('a:b#c'), 'session:a%3Ab%23c');
    assert.equal(offlineCacheScopeForSessionId('x'.repeat(200)), null);
    try {
      const scopeA = setShellOfflineCacheScopeForSession('session-a-synthetic');
      assert.equal(scopeA, 'session:session-a-synthetic');
      assert.equal(currentShellOfflineCacheScope(), scopeA);
      const cacheA = shellOfflineCache();
      await cacheA.set('boot', { rows: ['a'] });

      // Re-selecting the same server session (token refresh within one
      // login) keeps the same cache instance and its rows.
      assert.equal(setShellOfflineCacheScopeForSession('session-a-synthetic'), scopeA);
      assert.equal(shellOfflineCache(), cacheA);
      assert.deepEqual(await cacheA.get('boot'), { rows: ['a'] });

      // User switch: B's cache is a different instance and sees none of A.
      const scopeB = setShellOfflineCacheScopeForSession('session-b-synthetic');
      assert.notEqual(scopeB, scopeA);
      const cacheB = shellOfflineCache();
      assert.notEqual(cacheB, cacheA);
      assert.equal(await cacheB.get('boot'), undefined);
      await cacheB.set('boot', { rows: ['b'] });
      assert.deepEqual(await cacheB.get('boot'), { rows: ['b'] });

      // The logout/expiry snapshot covers every instantiated identity scope.
      assert.equal(shellOfflineCacheScopes().includes(scopeA), true);
      assert.equal(shellOfflineCacheScopes().includes(scopeB), true);

      // Switching back to A's session finds A's rows intact (switching
      // hides; only an explicit clear deletes), and clearing A explicitly
      // leaves B untouched.
      setShellOfflineCacheScopeForSession('session-a-synthetic');
      assert.deepEqual(await shellOfflineCache().get('boot'), { rows: ['a'] });
      await clearShellOfflineCaches([scopeA]);
      assert.equal(await shellOfflineCache().get('boot'), undefined);
      assert.deepEqual(await cacheB.get('boot'), { rows: ['b'] });

      // Logout/expiry rotation: a fresh generation every time, reading nothing.
      const gen1 = rotateShellOfflineCacheScope();
      assert.equal(gen1.startsWith('anon-gen-'), true);
      assert.equal(await shellOfflineCache().get('boot'), undefined);
      const gen2 = rotateShellOfflineCacheScope();
      assert.notEqual(gen2, gen1);
      assert.equal(currentShellOfflineCacheScope(), gen2);
    } finally {
      setShellOfflineCacheScope(null);
      await clearShellOfflineCache('session:session-a-synthetic');
      await clearShellOfflineCache('session:session-b-synthetic');
    }
    assert.equal(currentShellOfflineCacheScope(), 'shell');
  });
});

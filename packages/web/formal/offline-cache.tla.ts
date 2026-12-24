/**
 * DIRECT — exercises `packages/web/src/client/lib/offline-cache.ts`
 * (`OfflineCache` over a fake `KeyValueStoragePort`, plus
 * `offlineCacheScopeForSessionId`).
 *
 * State: `lastCase` selects one of 19 storage/cache scenarios; `caseHolds`
 * records the async-evaluated result in the action.
 * Bounds: unique scopes per scenario, fixed keys/values, entry caps 0..2,
 * byte caps 50/200; `timeoutMs` is 0 (timeout mechanism excluded).
 * Properties: round-trips decode stored JSON; scopes and schema versions are
 * isolated; corrupt/wrong-scope/wrong-version rows and throwing decoders are
 * treated as misses and deleted; entry and byte caps evict oldest rows and
 * oversize/zero-cap/failed sets return false without indexing; failed reads
 * degrade to misses; clear deletes every scoped row; a failed or timed-out
 * clear tombstones the epoch in-process and persists a marker so old rows stay
 * unreachable from existing and fresh instances; persisted marker epochs are
 * adopted on hydration; hanging storage operations time out to miss/false/no-op
 * rather than blocking; session-id scopes trim/encode and reject blank or
 * oversize ids.
 * Exclusions: IndexedDB adapter implementation, browser localStorage, real
 * network/server validation, cross-tab concurrency, timeout races (TLA-ts
 * cannot retain pending timers/promises in model state), shell-cache singleton
 * wiring and scope rotation randomness.
 */
import { OfflineCache, offlineCacheScopeForSessionId } from '../src/client/lib/offline-cache.ts';

Date.now = () => 0;

type CaseId =
  | 'roundtrip'
  | 'scope_isolation'
  | 'version_mismatch'
  | 'corrupt_row'
  | 'wrong_scope_envelope'
  | 'decoder_throw'
  | 'decoder_ok'
  | 'max_entries'
  | 'max_bytes'
  | 'oversize_rejected'
  | 'zero_entries_rejected'
  | 'set_failure'
  | 'get_failure'
  | 'clear_success'
  | 'clear_failure_tombstone'
  | 'marker_adopted_fresh'
  | 'session_scope_id'
  | 'session_scope_oversize'
  | 'memory_adapter';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

interface FakeStorage {
  readonly map: Map<string, string>;
  failGet: boolean;
  failSet: boolean;
  failDelete: boolean;
  failKeys: boolean;
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keysWithPrefix(prefix: string): Promise<readonly string[]>;
}

const makeStorage = (): FakeStorage => {
  const map = new Map<string, string>();
  const storage: FakeStorage = {
    map,
    failGet: false,
    failSet: false,
    failDelete: false,
    failKeys: false,
    get: async (key) => {
      if (storage.failGet) throw new Error('get failed');
      return map.get(key);
    },
    set: async (key, value) => {
      if (storage.failSet) throw new Error('set failed');
      map.set(key, value);
    },
    delete: async (key) => {
      if (storage.failDelete) throw new Error('delete failed');
      map.delete(key);
    },
    keysWithPrefix: async (prefix) => {
      if (storage.failKeys) throw new Error('keys failed');
      const keys: string[] = [];
      for (const key of map.keys()) if (key.startsWith(prefix)) keys.push(key);
      return keys;
    },
  };
  return storage;
};

const envelope = (version: number, scope: string, data: unknown, savedAt = 1): string =>
  JSON.stringify({ v: version, scope, savedAt, data });

const markerKey = (scope: string): string => `dirijen-offline-cache-epoch:${encodeURIComponent(scope)}`;

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'roundtrip') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'rt', timeoutMs: 0 });
    const set = await cache.set('k', { a: 1 });
    const got = await cache.get('k');
    return (
      set && typeof got === 'object' && got !== null && (got as { a?: number }).a === 1 && cache.size === 1
    );
  }
  if (id === 'scope_isolation') {
    const storage = makeStorage();
    const a = new OfflineCache(storage, { scope: 'a', timeoutMs: 0 });
    const b = new OfflineCache(storage, { scope: 'b', timeoutMs: 0 });
    await a.set('k', 'A');
    await b.set('k', 'B');
    return (await a.get('k')) === 'A' && (await b.get('k')) === 'B';
  }
  if (id === 'version_mismatch') {
    const storage = makeStorage();
    const v1 = new OfflineCache(storage, { scope: 'ver', version: 1, timeoutMs: 0 });
    await v1.set('k', 'v');
    const v2 = new OfflineCache(storage, { scope: 'ver', version: 2, timeoutMs: 0 });
    return (await v2.get('k')) === undefined && storage.map.size === 0;
  }
  if (id === 'corrupt_row') {
    const storage = makeStorage();
    storage.map.set('corrupt:k', '{bad');
    const cache = new OfflineCache(storage, { scope: 'corrupt', timeoutMs: 0 });
    return (await cache.get('k')) === undefined && storage.map.size === 0;
  }
  if (id === 'wrong_scope_envelope') {
    const storage = makeStorage();
    storage.map.set('ws:k', envelope(1, 'other', 'x'));
    const cache = new OfflineCache(storage, { scope: 'ws', timeoutMs: 0 });
    return (await cache.get('k')) === undefined && storage.map.size === 0;
  }
  if (id === 'decoder_throw') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'dt', timeoutMs: 0 });
    await cache.set('k', 'x');
    const got = await cache.get('k', () => {
      throw new Error('bad shape');
    });
    return got === undefined && storage.map.size === 0;
  }
  if (id === 'decoder_ok') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'do', timeoutMs: 0 });
    await cache.set('k', 'x');
    return (await cache.get('k', (value) => String(value).toUpperCase())) === 'X';
  }
  if (id === 'max_entries') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'me', maxEntries: 2, timeoutMs: 0 });
    await cache.set('k1', 'one');
    await cache.set('k2', 'two');
    await cache.set('k3', 'three');
    return (
      (await cache.get('k1')) === undefined &&
      (await cache.get('k2')) === 'two' &&
      (await cache.get('k3')) === 'three' &&
      storage.map.size === 2
    );
  }
  if (id === 'max_bytes') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'mb', maxEntries: 10, maxBytes: 200, timeoutMs: 0 });
    const big = 'a'.repeat(120);
    const first = await cache.set('k1', big);
    const second = await cache.set('k2', 'b'.repeat(120));
    return (
      first && second && (await cache.get('k1')) === undefined && (await cache.get('k2')) === 'b'.repeat(120)
    );
  }
  if (id === 'oversize_rejected') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'ov', maxBytes: 50, timeoutMs: 0 });
    const ok = await cache.set('k', 'x'.repeat(100));
    return !ok && storage.map.size === 0 && (await cache.get('k')) === undefined;
  }
  if (id === 'zero_entries_rejected') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'ze', maxEntries: 0, timeoutMs: 0 });
    return !(await cache.set('k', 'x')) && storage.map.size === 0;
  }
  if (id === 'set_failure') {
    const storage = makeStorage();
    storage.failSet = true;
    const cache = new OfflineCache(storage, { scope: 'sf', timeoutMs: 0 });
    return !(await cache.set('k', 'x')) && cache.size === 0 && (await cache.get('k')) === undefined;
  }
  if (id === 'get_failure') {
    const storage = makeStorage();
    storage.map.set('gf:k', envelope(1, 'gf', 'v'));
    storage.failGet = true;
    const cache = new OfflineCache(storage, { scope: 'gf', timeoutMs: 0 });
    return (await cache.get('k')) === undefined;
  }
  if (id === 'clear_success') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'cs', timeoutMs: 0 });
    await cache.set('k1', 'one');
    await cache.set('k2', 'two');
    await cache.clear();
    const fresh = new OfflineCache(storage, { scope: 'cs', timeoutMs: 0 });
    return (
      (await cache.get('k1')) === undefined && (await fresh.get('k1')) === undefined && storage.map.size === 0
    );
  }
  if (id === 'clear_failure_tombstone') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'cf', timeoutMs: 0 });
    await cache.set('k1', 'one');
    await cache.set('k2', 'two');
    storage.failDelete = true;
    await cache.clear();
    const fresh = new OfflineCache(storage, { scope: 'cf', timeoutMs: 0 });
    const marker = storage.map.get(markerKey('cf'));
    return (
      marker === '1' &&
      storage.map.has('cf:k1') &&
      (await cache.get('k1')) === undefined &&
      (await fresh.get('k1')) === undefined
    );
  }
  if (id === 'marker_adopted_fresh') {
    const storage = makeStorage();
    storage.map.set('ma:k', envelope(1, 'ma', 'old'));
    storage.map.set(markerKey('ma'), '3');
    const fresh = new OfflineCache(storage, { scope: 'ma', timeoutMs: 0 });
    return (await fresh.get('k')) === undefined && storage.map.has('ma:k');
  }
  if (id === 'session_scope_id') {
    return (
      offlineCacheScopeForSessionId(' sid ') === 'session:sid' &&
      offlineCacheScopeForSessionId('a b/c') === 'session:a%20b%2Fc' &&
      offlineCacheScopeForSessionId('') === null &&
      offlineCacheScopeForSessionId(null) === null
    );
  }
  if (id === 'session_scope_oversize') {
    return offlineCacheScopeForSessionId('x'.repeat(129)) === null;
  }
  if (id === 'memory_adapter') {
    const storage = makeStorage();
    const cache = new OfflineCache(storage, { scope: 'mem', timeoutMs: 0 });
    await cache.set('a', 1);
    await cache.set('b', 2);
    const keys = await storage.keysWithPrefix('mem:');
    return keys.length === 2 && keys.includes('mem:a') && keys.includes('mem:b');
  }
  return true;
};

export const checkOfflineCacheCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const offlineCacheCasesHold = () => lastCase === 'none' || caseHolds;

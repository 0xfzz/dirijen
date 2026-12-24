/**
 * DIRECT — exercises `packages/web/src/server/caches.ts`
 * (`TtlCoalescingCache` and `MetadataCache`): TTL freshness, LRU recency and
 * eviction, in-flight coalescing, rejection not cached, `cacheResult` veto,
 * `invalidate`/`invalidatePrefix`/`clear`, metadata key scoping and adapter
 * invalidation. Clocks are injected so no wall clock is read; the cache uses
 * production `Promise` semantics through awaited model actions.
 *
 * State: `lastCase` selects one of 16 cache scenarios; `caseHolds` records the
 * evaluated result.
 * Bounds: fixed literal keys (`a|b|c|p1|p2|adapterA\0/ws|adapterB\0/ws`),
 * injected clocks 0..40000, max entries 1|2, TTL 10ms/30s defaults, loader
 * counters 1..3.
 * Properties: fresh hits refresh LRU recency; entries expire at
 * `now - at >= ttlMs` and are deleted; eviction keeps at most `maxEntries`
 * newest distinct keys and clamps the option to >= 1; `set` replaces and
 * refreshes a key; concurrent `getOrLoad` shares one loader call while
 * sequential calls after settlement reuse the value; vetoed values and
 * rejected loads do not populate settled entries; `invalidate` forces a new
 * load and leaves an in-flight load resolving for existing awaiters;
 * prefix invalidation drops only matching keys; `clear` empties all state;
 * `MetadataCache` keys use `${adapterId}\0${cwd}` and `invalidateAdapter`
 * drops every cwd for that adapter while keeping other adapters; metadata
 * arrays are copied on set/load; default metadata TTL is exactly 30,000 ms.
 * Exclusions: real `Date.now`, cross-process caches, loader side effects,
 * database/metadata command contents.
 */
import { METADATA_CACHE_TTL_MS, MetadataCache, TtlCoalescingCache } from '../src/server/caches.ts';

type CaseId =
  | 'ttl_fresh_hit_refreshes_lru'
  | 'ttl_expiry_deletes'
  | 'lru_evicts_oldest'
  | 'max_entries_clamps_to_one'
  | 'set_existing_refreshes'
  | 'get_or_load_coalesces'
  | 'get_or_load_reuses_settled'
  | 'rejected_load_not_cached'
  | 'cache_result_veto'
  | 'invalidate_drops_settled_and_inflight'
  | 'invalidate_prefix'
  | 'clear_empty'
  | 'metadata_key_and_default_ttl'
  | 'metadata_adapter_invalidation'
  | 'metadata_copies_arrays'
  | 'metadata_set_peek_clock'
  | 'min_entries_evicts_when_under_one';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'ttl_fresh_hit_refreshes_lru') {
    let now = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 10, maxEntries: 2, now: () => now });
    cache.set('a', 1);
    now = 5;
    cache.set('b', 2);
    now = 9;
    if (cache.peek('a') !== 1) return false;
    // Peeks refreshed `a` so adding `c` must evict `b`, not `a`.
    cache.set('c', 3);
    return cache.peek('a') === 1 && cache.peek('b') === undefined && cache.peek('c') === 3;
  }
  if (id === 'ttl_expiry_deletes') {
    let now = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 10, maxEntries: 2, now: () => now });
    cache.set('a', 1);
    now = 9;
    if (cache.peek('a') !== 1 || cache.size !== 1) return false;
    const sizeAfterExpiry = (): number => cache.size;
    now = 10;
    if (cache.peek('a') !== undefined || sizeAfterExpiry() !== 0) return false;
    now = 19;
    cache.set('a', 1);
    now = 29;
    return cache.peek('a') === undefined && sizeAfterExpiry() === 0;
  }
  if (id === 'lru_evicts_oldest') {
    let now = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: 2, now: () => now });
    cache.set('a', 1);
    now = 1;
    cache.set('b', 2);
    now = 2;
    cache.set('c', 3);
    return (
      cache.peek('a') === undefined && cache.peek('b') === 2 && cache.peek('c') === 3 && cache.size === 2
    );
  }
  if (id === 'max_entries_clamps_to_one') {
    let now = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: 0, now: () => now });
    cache.set('a', 1);
    now = 1;
    cache.set('b', 2);
    return cache.size === 1 && cache.peek('a') === undefined && cache.peek('b') === 2;
  }
  if (id === 'set_existing_refreshes') {
    let now = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 10, maxEntries: 2, now: () => now });
    cache.set('a', 1);
    cache.set('b', 2);
    now = 8;
    cache.set('a', 3);
    now = 15;
    // `a` was refreshed at 8, so it is fresh; `b` expired at 10.
    return cache.peek('a') === 3 && cache.peek('b') === undefined && cache.size === 1;
  }
  if (id === 'get_or_load_coalesces') {
    const now = 0;
    let loads = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 10, maxEntries: 2, now: () => now });
    const loader = async (): Promise<number> => {
      loads += 1;
      return 7;
    };
    const [x, y] = await Promise.all([cache.getOrLoad('k', loader), cache.getOrLoad('k', loader)]);
    return loads === 1 && x === 7 && y === 7 && cache.peek('k') === 7;
  }
  if (id === 'get_or_load_reuses_settled') {
    let now = 0;
    let loads = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 10, maxEntries: 2, now: () => now });
    const loader = async (): Promise<number> => {
      loads += 1;
      return loads;
    };
    const first = await cache.getOrLoad('k', loader);
    const second = await cache.getOrLoad('k', loader);
    now = 10;
    const third = await cache.getOrLoad('k', loader);
    return first === 1 && second === 1 && loads === 2 && third === 2;
  }
  if (id === 'rejected_load_not_cached') {
    const now = 0;
    let loads = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: 2, now: () => now });
    const loader = async (): Promise<number> => {
      loads += 1;
      if (loads === 1) throw new Error('transient');
      return 9;
    };
    let rejected = false;
    try {
      await cache.getOrLoad('k', loader);
    } catch {
      rejected = true;
    }
    if (!rejected || cache.size !== 0) return false;
    const value = await cache.getOrLoad('k', loader);
    return value === 9 && loads === 2 && cache.peek('k') === 9;
  }
  if (id === 'cache_result_veto') {
    const now = 0;
    let loads = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: 2, now: () => now });
    const loader = async (): Promise<number> => {
      loads += 1;
      return 0;
    };
    const cacheResult = (value: number): boolean => value !== 0;
    const [a, b] = await Promise.all([
      cache.getOrLoad('k', loader, { cacheResult }),
      cache.getOrLoad('k', loader, { cacheResult }),
    ]);
    if (a !== 0 || b !== 0 || loads !== 1 || cache.size !== 0) return false;
    await cache.getOrLoad('k', loader, { cacheResult });
    const loadsAfterRetry = (): number => loads;
    const sizeAfterRetry = (): number => cache.size;
    return loadsAfterRetry() === 2 && sizeAfterRetry() === 0;
  }
  if (id === 'invalidate_drops_settled_and_inflight') {
    const now = 0;
    let loads = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: 2, now: () => now });
    let release!: (value: number) => void;
    const loader = (): Promise<number> => {
      loads += 1;
      return new Promise<number>((resolve) => {
        if (loads === 1) release = resolve;
        else resolve(11);
      });
    };
    const first = cache.getOrLoad('k', loader);
    cache.invalidate('k');
    const second = cache.getOrLoad('k', loader);
    release(5);
    const [x, y] = await Promise.all([first, second]);
    return loads === 2 && x === 5 && y === 11 && cache.peek('k') === 11 && cache.size === 1;
  }
  if (id === 'invalidate_prefix') {
    const now = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: 4, now: () => now });
    cache.set('a\0x', 1);
    cache.set('a\0y', 2);
    cache.set('b\0x', 3);
    cache.invalidatePrefix('a\0');
    return (
      cache.peek('a\0x') === undefined &&
      cache.peek('a\0y') === undefined &&
      cache.peek('b\0x') === 3 &&
      cache.size === 1
    );
  }
  if (id === 'clear_empty') {
    const now = 0;
    const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: 4, now: () => now });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    cache.clear();
    return (
      cache.size === 0 &&
      cache.peek('a') === undefined &&
      cache.peek('b') === undefined &&
      cache.peek('c') === undefined
    );
  }
  if (id === 'metadata_key_and_default_ttl') {
    return MetadataCache.keyFor('adapterA', '/ws') === 'adapterA\0/ws' && METADATA_CACHE_TTL_MS === 30_000;
  }
  if (id === 'metadata_adapter_invalidation') {
    const now = 0;
    const cache = new MetadataCache({ now: () => now });
    cache.set('adapterA\0/ws', { commands: [], mcpServers: [] });
    cache.set('adapterA\0/other', { commands: [], mcpServers: [] });
    cache.set('adapterB\0/ws', { commands: [], mcpServers: [] });
    cache.invalidateAdapter('adapterA');
    if (cache.peek('adapterA\0/ws') !== undefined || cache.peek('adapterA\0/other') !== undefined) {
      return false;
    }
    return cache.peek('adapterB\0/ws') !== undefined;
  }
  if (id === 'metadata_copies_arrays') {
    const now = 0;
    const cache = new MetadataCache({ now: () => now });
    const commands = ['c1'] as unknown as Configuration['commands'];
    const mcpServers = [] as unknown as Configuration['mcpServers'];
    cache.set('k', { commands, mcpServers });
    (commands as unknown as string[]).push('mutated');
    const peeked = cache.peek('k');
    if (peeked === undefined || (peeked.commands as unknown as string[]).length !== 1) return false;
    const loadedCommands = ['d1'] as unknown as Configuration['commands'];
    const loaded = await cache.getOrLoad('k2', async () => ({
      commands: loadedCommands,
      mcpServers: [] as unknown as Configuration['mcpServers'],
    }));
    (loadedCommands as unknown as string[]).push('mutated');
    if ((loaded.commands as unknown as string[]).length !== 1) return false;
    return loaded.at === 0;
  }
  if (id === 'metadata_set_peek_clock') {
    let now = 0;
    const cache = new MetadataCache({ ttlMs: 10, now: () => now });
    cache.set('k', { commands: [], mcpServers: [] });
    now = 9;
    if (cache.peek('k')?.at !== 0) return false;
    now = 10;
    return cache.peek('k') === undefined;
  }
  // min_entries_evicts_when_under_one
  const now = 0;
  const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: -5, now: () => now });
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  return cache.size === 1 && cache.peek('c') === 3;
};

type Configuration = Awaited<ReturnType<MetadataCache['getOrLoad']>>;

export const checkCacheCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const cacheCasesHold = () => lastCase === 'none' || caseHolds;

/**
 * Small TTL + in-flight coalescing caches for web-server hot paths.
 *
 * One generic implementation (`TtlCoalescingCache`) backs the specialised
 * `MetadataCache` below and the git-panel result cache, so the coalescing,
 * TTL, and LRU-eviction semantics live in exactly one place. Loaders that
 * reject are never cached: the in-flight entry is dropped and the next
 * caller retries the load.
 */

import type { Command, McpServerStatus } from '@dirijen/protocol';

export interface TtlCoalescingCacheOptions {
  /** Ms a settled value stays fresh. Default 1000. */
  readonly ttlMs?: number;
  /** Max settled entries; oldest (least recently used) evicted first. Default 128. */
  readonly maxEntries?: number;
  /** Clock, injectable for tests. Default `Date.now`. */
  readonly now?: () => number;
}

interface SettledEntry<V> {
  readonly value: V;
  readonly at: number;
}

export class TtlCoalescingCache<V> {
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #now: () => number;
  readonly #settled = new Map<string, SettledEntry<V>>();
  readonly #inflight = new Map<string, Promise<V>>();

  constructor(options: TtlCoalescingCacheOptions = {}) {
    this.#ttlMs = options.ttlMs ?? 1_000;
    this.#maxEntries = Math.max(1, options.maxEntries ?? 128);
    this.#now = options.now ?? Date.now;
  }

  /** Fresh settled value for `key`, if any. A hit refreshes LRU recency. */
  peek(key: string): V | undefined {
    const entry = this.#settled.get(key);
    if (entry === undefined) return undefined;
    if (this.#now() - entry.at >= this.#ttlMs) {
      this.#settled.delete(key);
      return undefined;
    }
    this.#settled.delete(key);
    this.#settled.set(key, entry);
    return entry.value;
  }

  /** Store a settled value directly (e.g. metadata learned by a `prepare` pass). */
  set(key: string, value: V): void {
    this.#settled.delete(key);
    this.#settled.set(key, { value, at: this.#now() });
    this.#evictOverflow();
  }

  /**
   * Return the fresh cached value, the shared in-flight load, or start a new
   * load. `cacheResult` may veto caching a settled value (transient failures
   * modelled as values rather than throws); vetoed values still coalesce
   * while in flight.
   */
  getOrLoad(
    key: string,
    loader: () => Promise<V>,
    options?: { readonly cacheResult?: (value: V) => boolean },
  ): Promise<V> {
    const fresh = this.peek(key);
    if (fresh !== undefined) return Promise.resolve(fresh);
    const pending = this.#inflight.get(key);
    if (pending !== undefined) return pending;

    const entry: { promise: Promise<V> | undefined } = { promise: undefined };
    const load = (async (): Promise<V> => {
      const value = await loader();
      // Do not repopulate the cache with a load whose entry was invalidated
      // (or replaced) while it was in flight.
      if (this.#inflight.get(key) === entry.promise && (options?.cacheResult?.(value) ?? true)) {
        this.#settled.delete(key);
        this.#settled.set(key, { value, at: this.#now() });
        this.#evictOverflow();
      }
      return value;
    })();
    entry.promise = load;
    this.#inflight.set(key, load);
    const forget = (): void => {
      if (this.#inflight.get(key) === load) this.#inflight.delete(key);
    };
    void load.then(forget, forget);
    return load;
  }

  /** Drop one entry (settled and in-flight bookkeeping; a running load still resolves for its awaiters). */
  invalidate(key: string): void {
    this.#settled.delete(key);
    this.#inflight.delete(key);
  }

  /** Drop every settled entry whose key starts with `prefix`. */
  invalidatePrefix(prefix: string): void {
    for (const key of this.#settled.keys()) {
      if (key.startsWith(prefix)) this.#settled.delete(key);
    }
    for (const key of this.#inflight.keys()) {
      if (key.startsWith(prefix)) this.#inflight.delete(key);
    }
  }

  clear(): void {
    this.#settled.clear();
    this.#inflight.clear();
  }

  get size(): number {
    return this.#settled.size;
  }

  #evictOverflow(): void {
    while (this.#settled.size > this.#maxEntries) {
      const oldest = this.#settled.keys().next().value;
      if (oldest === undefined) return;
      this.#settled.delete(oldest);
    }
  }
}

/** Offline adapter metadata for one `(adapterId, cwd)` pair, learned by `prepare`. */
export interface AdapterMetadata {
  readonly commands: Command[];
  readonly mcpServers: McpServerStatus[];
  readonly at: number;
}

export const METADATA_CACHE_TTL_MS = 30_000;

/**
 * TTL (30s) cache of offline `commands`/`mcpServers` per adapter+cwd, with
 * in-flight coalescing so concurrent session creates share one metadata scan.
 * Keys are `${adapterId}\0${cwd}`; `invalidateAdapter` drops every cwd for an
 * adapter (the seam a future adapter register/unregister hook would call —
 * core-side caching in `prepare` remains the better long-term home).
 */
export class MetadataCache {
  readonly #cache: TtlCoalescingCache<AdapterMetadata>;
  readonly #now: () => number;

  constructor(
    options: { readonly ttlMs?: number; readonly maxEntries?: number; readonly now?: () => number } = {},
  ) {
    this.#now = options.now ?? Date.now;
    this.#cache = new TtlCoalescingCache<AdapterMetadata>({
      ttlMs: options.ttlMs ?? METADATA_CACHE_TTL_MS,
      maxEntries: options.maxEntries ?? 64,
      now: this.#now,
    });
  }

  static keyFor(adapterId: string, cwd: string): string {
    return `${adapterId}\0${cwd}`;
  }

  peek(key: string): AdapterMetadata | undefined {
    return this.#cache.peek(key);
  }

  set(key: string, value: { readonly commands: Command[]; readonly mcpServers: McpServerStatus[] }): void {
    this.#cache.set(key, {
      commands: [...value.commands],
      mcpServers: [...value.mcpServers],
      at: this.#now(),
    });
  }

  getOrLoad(
    key: string,
    loader: () => Promise<{ readonly commands: Command[]; readonly mcpServers: McpServerStatus[] }>,
  ): Promise<AdapterMetadata> {
    return this.#cache.getOrLoad(key, async () => {
      const loaded = await loader();
      return { commands: [...loaded.commands], mcpServers: [...loaded.mcpServers], at: this.#now() };
    });
  }

  invalidate(key: string): void {
    this.#cache.invalidate(key);
  }

  /** Drop every cwd cached for one adapter. */
  invalidateAdapter(adapterId: string): void {
    this.#cache.invalidatePrefix(`${adapterId}\0`);
  }

  clear(): void {
    this.#cache.clear();
  }
}

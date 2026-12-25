/**
 * Bounded, insertion-ordered LRU cache shared by client engines and caches.
 *
 * Hits re-insert the entry as newest; writes evict the oldest entries until
 * both the entry and optional total-weight caps hold. Oversize writes are
 * ignored so one huge value can never flush the whole cache.
 */

export interface BoundedLruCacheOptions<K> {
  readonly maxEntries: number;
  /** Optional total weight cap; requires `weigh` when keys have non-unit weights. */
  readonly maxWeight?: number | undefined;
  readonly weigh?: ((key: K) => number) | undefined;
}

export class BoundedLruCache<K, V> {
  readonly #map = new Map<K, V>();
  readonly #weights = new Map<K, number>();
  readonly #maxEntries: number;
  readonly #maxWeight: number | undefined;
  readonly #weigh: (key: K) => number;
  #totalWeight = 0;

  constructor(options: BoundedLruCacheOptions<K>) {
    this.#maxEntries = Math.max(0, Math.trunc(options.maxEntries));
    this.#maxWeight = options.maxWeight;
    this.#weigh = options.weigh ?? (() => 1);
  }

  get size(): number {
    return this.#map.size;
  }

  get totalWeight(): number {
    return this.#totalWeight;
  }

  has(key: K): boolean {
    return this.#map.has(key);
  }

  peek(key: K): V | undefined {
    return this.#map.get(key);
  }

  get(key: K): V | undefined {
    const hit = this.#map.get(key);
    if (hit === undefined) return undefined;
    this.#map.delete(key);
    this.#map.set(key, hit);
    return hit;
  }

  set(key: K, value: V): void {
    if (this.#maxEntries === 0) return;
    const weight = this.#weigh(key);
    if (!Number.isFinite(weight) || weight < 0) return;
    if (this.#maxWeight !== undefined && weight > this.#maxWeight) return;

    const previous = this.#weights.get(key);
    if (previous !== undefined) {
      this.#map.delete(key);
      this.#weights.delete(key);
      this.#totalWeight -= previous;
    }

    while (
      (this.#map.size >= this.#maxEntries ||
        (this.#maxWeight !== undefined && this.#totalWeight + weight > this.#maxWeight)) &&
      this.#map.size > 0
    ) {
      const oldest = this.#map.keys().next().value as K | undefined;
      if (oldest === undefined) break;
      this.delete(oldest);
    }

    this.#map.set(key, value);
    this.#weights.set(key, weight);
    this.#totalWeight += weight;
  }

  delete(key: K): boolean {
    if (!this.#map.delete(key)) return false;
    const weight = this.#weights.get(key);
    if (weight !== undefined) {
      this.#weights.delete(key);
      this.#totalWeight -= weight;
    }
    return true;
  }

  clear(): void {
    this.#map.clear();
    this.#weights.clear();
    this.#totalWeight = 0;
  }

  /** Entries oldest-first, matching Map insertion order. */
  entries(): IterableIterator<[K, V]> {
    return this.#map.entries();
  }

  keys(): IterableIterator<K> {
    return this.#map.keys();
  }
}

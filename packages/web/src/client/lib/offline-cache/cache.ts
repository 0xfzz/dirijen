/**
 * Versioned, scoped, bounded LRU offline cache over a storage port.
 */

import {
  EPOCH_MARKER_PREFIX,
  envelopeSavedAt,
  epochFloorForScope,
  isCurrentEnvelope,
  parseEnvelope,
  parseEpochMarker,
  recordInvalidatedEpoch,
} from './envelope.ts';
import { type KeyValueStoragePort, serializeStorageKey } from './storage.ts';

export interface OfflineCacheOptions {
  /** User/session scope; entries are invisible across scopes and clearable per scope. */
  readonly scope: string;
  /** Schema version of stored payloads; mismatches are misses. */
  readonly version?: number;
  readonly maxEntries?: number;
  readonly maxBytes?: number;
  /**
   * Per-storage-operation timeout (ms): a blocked IndexedDB must degrade to a
   * miss/no-op/false instead of hanging boot. Default 300; `<= 0` disables.
   */
  readonly timeoutMs?: number;
}

export const OFFLINE_CACHE_DEFAULT_MAX_ENTRIES = 50;
export const OFFLINE_CACHE_DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const OFFLINE_CACHE_SCHEMA_VERSION = 2;
export const OFFLINE_CACHE_DEFAULT_TIMEOUT_MS = 300;
/** Legacy unauthenticated scope, kept for backward compatibility. */
export const OFFLINE_CACHE_DEFAULT_SCOPE = 'shell';

/** Validator for a cached payload; throws when the stored shape is wrong. */
export type OfflineCacheDecoder<T> = (value: unknown) => T;

/**
 * Versioned, scoped, bounded LRU over a {@link KeyValueStoragePort}. All
 * storage failures degrade to misses/no-ops — the cache must never break
 * (or block) the app it accelerates.
 *
 * The entry/byte index is hydrated lazily (once per instance) from persisted
 * keys on first use, so caps are global across reloads — not just for keys
 * touched in the current page lifetime. Hydration indexes rows oldest
 * `savedAt` first, so reload-time eviction drops the least recently saved
 * rows regardless of storage enumeration order. Every storage operation is
 * bounded by `timeoutMs` (default {@link OFFLINE_CACHE_DEFAULT_TIMEOUT_MS});
 * a timeout is a miss/no-op/false, never a hang — and a timed-out
 * {@link clear} tombstones the scope's epoch instead of leaving its rows
 * readable (see {@link clear}).
 */
export class OfflineCache {
  readonly #storage: KeyValueStoragePort;
  readonly #baseScope: string;
  readonly #version: number;
  readonly #maxEntries: number;
  readonly #maxBytes: number;
  readonly #timeoutMs: number;
  /** Insertion-ordered key -> byte size index for eviction accounting. */
  readonly #index = new Map<string, number>();
  #totalBytes = 0;
  /**
   * Clear epoch for this scope: 0 is the legacy layout, >= 1 means a prior
   * {@link clear} failed to prove deletion and the rows it counted are
   * tombstoned. Adopted from the process registry / persisted marker; never
   * decreases within an instance.
   */
  #epoch = 0;
  #hydratePromise: Promise<void> | null = null;
  #hydrateEpoch: number | null = null;
  #hydratedEpoch = -1;

  constructor(storage: KeyValueStoragePort, options: OfflineCacheOptions) {
    this.#storage = storage;
    this.#baseScope = options.scope;
    this.#epoch = epochFloorForScope(options.scope);
    this.#version = options.version ?? OFFLINE_CACHE_SCHEMA_VERSION;
    this.#maxEntries = options.maxEntries ?? OFFLINE_CACHE_DEFAULT_MAX_ENTRIES;
    this.#maxBytes = options.maxBytes ?? OFFLINE_CACHE_DEFAULT_MAX_BYTES;
    this.#timeoutMs = options.timeoutMs ?? OFFLINE_CACHE_DEFAULT_TIMEOUT_MS;
  }

  /** Effective scope for an epoch (0 = the base scope verbatim, for compatibility). */
  #effectiveScope(epoch: number): string {
    return epoch === 0 ? this.#baseScope : `${this.#baseScope}#${epoch}`;
  }

  #markerKey(): string {
    return `${EPOCH_MARKER_PREFIX}${encodeURIComponent(this.#baseScope)}`;
  }

  /** Adopt a newer epoch tombstoned by another instance in this process. */
  #syncEpochFromRegistry(): void {
    const floor = epochFloorForScope(this.#baseScope);
    if (floor <= this.#epoch) return;
    this.#epoch = floor;
    this.#index.clear();
    this.#totalBytes = 0;
    this.#hydratedEpoch = -1;
  }

  /** Tombstone the current epoch (fail-closed clear); returns the new epoch. */
  #invalidateCurrentEpoch(): number {
    const next = Math.max(this.#epoch, epochFloorForScope(this.#baseScope)) + 1;
    this.#epoch = next;
    recordInvalidatedEpoch(this.#baseScope, next);
    this.#index.clear();
    this.#totalBytes = 0;
    this.#hydratedEpoch = -1;
    return next;
  }

  async #readPersistedEpoch(): Promise<number | null> {
    try {
      const raw = await this.#withTimeout(this.#storage.get(this.#markerKey()));
      return parseEpochMarker(raw);
    } catch {
      return null;
    }
  }

  /** Race a storage operation against the timeout; reject on expiry. */
  async #withTimeout<T>(operation: Promise<T>): Promise<T> {
    if (this.#timeoutMs <= 0) return operation;
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    let onAbort: (() => void) | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new Error('offline cache storage timed out'));
      if (timeout.aborted) onAbort();
      else timeout.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([operation, timedOut]);
    } finally {
      if (onAbort !== undefined) timeout.removeEventListener('abort', onAbort);
    }
  }

  /** Delete one row; resolves `false` (never rejects) on failure/timeout. */
  async #deleteBestEffort(storageKey: string): Promise<boolean> {
    try {
      await this.#withTimeout(this.#storage.delete(storageKey));
      return true;
    } catch {
      // Best-effort prune/eviction: the next instance's hydration re-checks.
      // Callers that must prove deletion (clear) inspect the boolean.
      return false;
    }
  }

  /**
   * Best-effort removal of an epoch-abandoned write. The caller holds the
   * adapter's key serial section, so another cache instance cannot replace
   * this value between the identity check and delete.
   */
  async #deleteOwnRawBestEffort(storageKey: string, expectedRaw: string): Promise<void> {
    try {
      const persisted = await this.#withTimeout(this.#storage.get(storageKey));
      if (persisted !== expectedRaw) return;
      await this.#withTimeout(this.#storage.delete(storageKey));
    } catch {
      // Orphaned old epochs remain unreachable; a later hydration may retry.
    }
  }

  /**
   * Load persisted keys into the index once per epoch: adopt any persisted
   * tombstone epoch, learn byte sizes from the raws, prune
   * wrong-version/oversize/corrupt entries, then evict beyond caps (oldest
   * `savedAt` first). Never rejects; concurrent first operations share the
   * same in-flight promise, and an epoch bump mid-hydration aborts the stale
   * pass so the loop re-hydrates under the new epoch.
   */
  async #hydrate(): Promise<void> {
    for (;;) {
      this.#syncEpochFromRegistry();
      const epoch = this.#epoch;
      if (this.#hydratedEpoch === epoch) return;
      if (this.#hydrateEpoch === epoch && this.#hydratePromise !== null) {
        await this.#hydratePromise;
        continue;
      }
      const promise = this.#doHydrate(epoch);
      this.#hydratePromise = promise;
      this.#hydrateEpoch = epoch;
      try {
        await promise;
      } finally {
        if (this.#hydratePromise === promise) {
          this.#hydratePromise = null;
          this.#hydrateEpoch = null;
        }
      }
    }
  }

  async #doHydrate(startEpoch: number): Promise<void> {
    let epoch = startEpoch;
    const persistedEpoch = await this.#readPersistedEpoch();
    if (persistedEpoch !== null && persistedEpoch > epoch) {
      const floor = epochFloorForScope(this.#baseScope);
      epoch = Math.max(persistedEpoch, floor);
      this.#epoch = epoch;
      if (epoch > floor) recordInvalidatedEpoch(this.#baseScope, epoch);
      this.#index.clear();
      this.#totalBytes = 0;
    }
    // An epoch bump from another instance while reading the marker aborts
    // this pass; #hydrate loops and re-hydrates under the new epoch.
    if (this.#epoch !== epoch) return;

    const scope = this.#effectiveScope(epoch);
    let keys: readonly string[];
    try {
      keys = await this.#withTimeout(this.#storage.keysWithPrefix(this.#prefix(epoch)));
    } catch {
      if (this.#epoch === epoch) this.#hydratedEpoch = epoch;
      return;
    }
    // Reads run concurrently so a hanging adapter costs one timeout total,
    // not one per key; results are then indexed oldest-`savedAt` first so
    // insertion-order eviction drops the least recently saved rows, whatever
    // order storage enumerated the keys in.
    const raws = await Promise.all(
      keys.map(async (storageKey) => {
        try {
          return { storageKey, raw: await this.#withTimeout(this.#storage.get(storageKey)) };
        } catch {
          return { storageKey, raw: undefined };
        }
      }),
    );
    if (this.#epoch !== epoch) return;
    const current: { storageKey: string; raw: string; savedAt: number }[] = [];
    const stale: string[] = [];
    for (const { storageKey, raw } of raws) {
      if (raw === undefined) continue;
      if (!isCurrentEnvelope(raw, this.#version, scope) || raw.length > this.#maxBytes) {
        stale.push(storageKey);
        continue;
      }
      current.push({ storageKey, raw, savedAt: envelopeSavedAt(raw) ?? Number.NEGATIVE_INFINITY });
    }
    current.sort((a, b) => a.savedAt - b.savedAt);
    for (const { storageKey, raw } of current) this.#touch(storageKey, raw.length);
    stale.push(...this.#evictBeyondCaps());
    if (this.#epoch !== epoch) return;
    this.#hydratedEpoch = epoch;
    await Promise.all(stale.map((storageKey) => this.#deleteBestEffort(storageKey)));
  }

  /** Forget oldest entries until both caps hold; returns the evicted keys. */
  #evictBeyondCaps(exclude?: string): string[] {
    const evicted: string[] = [];
    while (
      (this.#index.size > this.#maxEntries || this.#totalBytes > this.#maxBytes) &&
      this.#index.size > 0
    ) {
      let oldest: string | undefined;
      for (const key of this.#index.keys()) {
        if (key !== exclude) {
          oldest = key;
          break;
        }
      }
      if (oldest === undefined) break;
      this.#forget(oldest);
      evicted.push(oldest);
    }
    return evicted;
  }

  #prefix(epoch: number): string {
    return `${this.#effectiveScope(epoch)}:`;
  }

  #storageKey(key: string, epoch: number): string {
    return `${this.#effectiveScope(epoch)}:${key}`;
  }

  #touch(storageKey: string, bytes: number): void {
    const existing = this.#index.get(storageKey);
    if (existing !== undefined) this.#totalBytes -= existing;
    this.#index.delete(storageKey);
    this.#index.set(storageKey, bytes);
    this.#totalBytes += bytes;
  }

  #forget(storageKey: string): void {
    const existing = this.#index.get(storageKey);
    if (existing !== undefined) {
      this.#index.delete(storageKey);
      this.#totalBytes -= existing;
    }
  }

  async get(key: string): Promise<unknown | undefined>;
  async get<T>(key: string, decode: OfflineCacheDecoder<T>): Promise<T | undefined>;
  async get<T>(key: string, decode?: OfflineCacheDecoder<T>): Promise<unknown | undefined> {
    await this.#hydrate();
    this.#syncEpochFromRegistry();
    if (this.#hydratedEpoch !== this.#epoch) await this.#hydrate();
    const epoch = this.#epoch;
    const scope = this.#effectiveScope(epoch);
    const storageKey = this.#storageKey(key, epoch);
    let raw: string | undefined;
    try {
      raw = await this.#withTimeout(this.#storage.get(storageKey));
    } catch {
      return undefined;
    }
    // A clear tombstoned this epoch while the read was in flight: the row
    // belongs to the old identity and must never surface under the new one.
    if (this.#epoch !== epoch) return undefined;
    if (raw === undefined) {
      this.#forget(storageKey);
      return undefined;
    }
    const envelope = parseEnvelope(raw);
    if (envelope === null || envelope.v !== this.#version || envelope.scope !== scope) {
      this.#forget(storageKey);
      await this.#deleteBestEffort(storageKey);
      return undefined;
    }
    if (this.#epoch !== epoch) return undefined;
    let decoded: unknown = envelope.data;
    if (decode !== undefined) {
      try {
        decoded = decode(envelope.data);
      } catch {
        this.#forget(storageKey);
        await this.#deleteBestEffort(storageKey);
        return undefined;
      }
    }
    this.#touch(storageKey, raw.length);
    return decoded;
  }

  async set(key: string, value: unknown): Promise<boolean> {
    await this.#hydrate();
    this.#syncEpochFromRegistry();
    if (this.#hydratedEpoch !== this.#epoch) await this.#hydrate();
    const epoch = this.#epoch;
    const storageKey = this.#storageKey(key, epoch);
    const envelope = {
      v: this.#version,
      scope: this.#effectiveScope(epoch),
      savedAt: Date.now(),
      data: value,
    };
    let raw: string;
    try {
      raw = JSON.stringify(envelope);
    } catch {
      return false;
    }
    if (raw.length > this.#maxBytes) return false;
    if (this.#maxEntries < 1) return false;

    // Plan evictions against a snapshot WITHOUT mutating the index: the new
    // entry becomes newest, so only older entries can be evicted for it.
    const projected = [...this.#index.entries()].filter(([existing]) => existing !== storageKey);
    let projectedBytes = raw.length;
    for (const [, bytes] of projected) projectedBytes += bytes;
    const evicted: string[] = [];
    while (
      (projected.length + 1 > this.#maxEntries || projectedBytes > this.#maxBytes) &&
      projected.length > 0
    ) {
      const oldest = projected.shift();
      if (oldest === undefined) break;
      evicted.push(oldest[0]);
      projectedBytes -= oldest[1];
    }

    // Persist FIRST. On failure the index is left untouched, so it never
    // claims entries that storage does not hold (and vice versa). Keep the
    // write and any stale-generation conditional cleanup in one adapter-key
    // serial section, so cleanup cannot delete a newer cache value.
    let staleCleanupAttempted = false;
    try {
      await serializeStorageKey(this.#storage, storageKey, async () => {
        // This operation may have waited behind another same-key write while
        // a clear advanced the epoch. Re-check immediately before persisting.
        this.#syncEpochFromRegistry();
        if (this.#epoch !== epoch) return;
        await this.#withTimeout(this.#storage.set(storageKey, raw));
        this.#syncEpochFromRegistry();
        if (this.#epoch === epoch) return;
        staleCleanupAttempted = true;
        await this.#deleteOwnRawBestEffort(storageKey, raw);
      });
    } catch {
      return false;
    }
    this.#syncEpochFromRegistry();
    if (this.#epoch !== epoch) {
      // A tombstone may land just after the serial section released. Make at
      // most one conditional cleanup attempt for this exact abandoned raw.
      if (!staleCleanupAttempted) {
        await serializeStorageKey(this.#storage, storageKey, () =>
          this.#deleteOwnRawBestEffort(storageKey, raw),
        );
      }
      return false;
    }
    // Now mutate the index to match the plan. Evicted rows are deleted
    // best-effort; a failed delete is rediscovered and pruned by the next
    // instance's hydration.
    for (const evictKey of evicted) this.#forget(evictKey);
    this.#touch(storageKey, raw.length);
    await Promise.all(evicted.map((evictKey) => this.#deleteBestEffort(evictKey)));
    // Sweep in case a concurrent set() grew the index while we persisted.
    const swept = this.#evictBeyondCaps(storageKey);
    await Promise.all(swept.map((evictKey) => this.#deleteBestEffort(evictKey)));
    this.#syncEpochFromRegistry();
    return this.#epoch === epoch && this.#index.has(storageKey);
  }

  /**
   * Drop every entry in this cache's scope (logout / user switch).
   *
   * Fail-closed: when listing or deleting cannot prove every row is gone
   * (storage error or the bounded timeout), the current epoch is tombstoned
   * — in this process via the epoch registry and across reloads via a
   * persisted marker, both best-effort and time-bounded. Orphaned rows stay
   * under the old effective scope, unreachable by this cache, by new
   * instances, and (with per-session scopes) by the next identity. A failed
   * clear still resolves: it must not break logout, and the tombstone —
   * not deletion — is what guarantees isolation.
   */
  async clear(): Promise<void> {
    await this.#hydrate();
    this.#syncEpochFromRegistry();
    if (this.#hydratedEpoch !== this.#epoch) await this.#hydrate();
    const epoch = this.#epoch;
    const prefix = this.#prefix(epoch);
    this.#index.clear();
    this.#totalBytes = 0;
    let failed = false;
    try {
      const keys = await this.#withTimeout(this.#storage.keysWithPrefix(prefix));
      const deleted = await Promise.all(keys.map((key) => this.#deleteBestEffort(key)));
      if (deleted.some((ok) => !ok)) failed = true;
    } catch {
      failed = true;
    }
    if (!failed) return;
    const tombstoneEpoch = this.#invalidateCurrentEpoch();
    try {
      await this.#withTimeout(this.#storage.set(this.#markerKey(), String(tombstoneEpoch)));
    } catch {
      // Marker is best-effort: the in-process registry above still isolates
      // this session, and production wiring rotates to a fresh scope for
      // the next identity, whose rows never share this prefix.
    }
  }

  /** Current tracked entry count (diagnostics/tests). */
  get size(): number {
    this.#syncEpochFromRegistry();
    return this.#index.size;
  }
}

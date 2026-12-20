/**
 * Bounded local-first cache for remote-friendly instant boot.
 *
 * Port + adapters (AGENTS.md): {@link KeyValueStoragePort} is implemented by
 * an IndexedDB adapter where available and an in-memory adapter otherwise
 * (tests, locked-down browsers). On top sits a versioned, user-scoped LRU
 * with hard entry/byte caps: stale schema versions and other users' entries
 * are invisible, and the cache can never grow without bound. Values are
 * opaque JSON — callers own their shapes; secrets/auth tokens must never be
 * stored here (auth state stays in-memory + HttpOnly cookies).
 */

export interface KeyValueStoragePort {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keysWithPrefix(prefix: string): Promise<readonly string[]>;
}

/** In-memory adapter: the fallback when IndexedDB is unavailable. */
export class MemoryStorageAdapter implements KeyValueStoragePort {
  readonly #map = new Map<string, string>();

  get(key: string): Promise<string | undefined> {
    return Promise.resolve(this.#map.get(key));
  }

  set(key: string, value: string): Promise<void> {
    this.#map.set(key, value);
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.#map.delete(key);
    return Promise.resolve();
  }

  keysWithPrefix(prefix: string): Promise<readonly string[]> {
    return Promise.resolve([...this.#map.keys()].filter((key) => key.startsWith(prefix)));
  }
}

const DB_NAME = 'dirijen-offline-cache';
const STORE_NAME = 'entries';

interface IdbRequest<T> {
  readonly result: T;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
}

interface IdbCursor {
  readonly key: string;
  continue(): void;
}

interface IdbObjectStore {
  get(key: string): IdbRequest<string | undefined>;
  put(value: string, key: string): IdbRequest<unknown>;
  delete(key: string): IdbRequest<unknown>;
  openCursor(): IdbRequest<IdbCursor | null>;
}

interface IdbDatabase {
  transaction(store: string, mode: string): { objectStore(name: string): IdbObjectStore };
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string): unknown;
  onerror: (() => void) | null;
  onversionchange: (() => void) | null;
}

interface IdbFactory {
  open(name: string, version: number): IdbRequest<IdbDatabase> & { onupgradeneeded: (() => void) | null };
}

function idbFactory(): IdbFactory | null {
  const candidate = (globalThis as { indexedDB?: IdbFactory }).indexedDB;
  return candidate !== undefined && typeof candidate.open === 'function' ? candidate : null;
}

function requestToPromise<T>(request: IdbRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('indexedDB request failed'));
  });
}

/**
 * IndexedDB adapter. Opens lazily on first use; any failure surfaces to the
 * caller, which treats the cache as a miss (see {@link OfflineCache}).
 */
export class IndexedDbStorageAdapter implements KeyValueStoragePort {
  readonly #factory: IdbFactory;
  #dbPromise: Promise<IdbDatabase> | null = null;

  constructor(factory: IdbFactory) {
    this.#factory = factory;
  }

  #db(): Promise<IdbDatabase> {
    if (this.#dbPromise === null) {
      this.#dbPromise = (async () => {
        const request = this.#factory.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
        };
        const db = await requestToPromise(request);
        db.onversionchange = () => {
          this.#dbPromise = null;
        };
        return db;
      })();
    }
    return this.#dbPromise;
  }

  async #store(mode: string): Promise<IdbObjectStore> {
    const db = await this.#db();
    return db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
  }

  async get(key: string): Promise<string | undefined> {
    const store = await this.#store('readonly');
    return requestToPromise(store.get(key));
  }

  async set(key: string, value: string): Promise<void> {
    const store = await this.#store('readwrite');
    await requestToPromise(store.put(value, key));
  }

  async delete(key: string): Promise<void> {
    const store = await this.#store('readwrite');
    await requestToPromise(store.delete(key));
  }

  async keysWithPrefix(prefix: string): Promise<readonly string[]> {
    const store = await this.#store('readonly');
    return new Promise<readonly string[]>((resolve, reject) => {
      const keys: string[] = [];
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor === null) {
          resolve(keys);
          return;
        }
        if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) keys.push(cursor.key);
        cursor.continue();
      };
      request.onerror = () => reject(new Error('indexedDB cursor failed'));
    });
  }
}

/** Preferred storage: IndexedDB when present, memory otherwise. */
export function createOfflineCacheStorage(): KeyValueStoragePort {
  const factory = idbFactory();
  return factory === null ? new MemoryStorageAdapter() : new IndexedDbStorageAdapter(factory);
}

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
export const OFFLINE_CACHE_SCHEMA_VERSION = 1;
export const OFFLINE_CACHE_DEFAULT_TIMEOUT_MS = 300;
/** Legacy unauthenticated scope, kept for backward compatibility. */
export const OFFLINE_CACHE_DEFAULT_SCOPE = 'shell';

/** Validator for a cached payload; throws when the stored shape is wrong. */
export type OfflineCacheDecoder<T> = (value: unknown) => T;

interface ParsedEnvelope {
  readonly v: unknown;
  readonly scope: unknown;
  readonly savedAt: unknown;
  readonly data: unknown;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEnvelope(raw: string): ParsedEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return null;
    return {
      v: parsed['v'],
      scope: parsed['scope'],
      savedAt: parsed['savedAt'],
      data: parsed['data'],
    };
  } catch {
    return null;
  }
}

/** True when a raw stored value is a well-formed envelope for this version+scope. */
function isCurrentEnvelope(raw: string, version: number, scope: string): boolean {
  const parsed = parseEnvelope(raw);
  return parsed !== null && parsed.v === version && parsed.scope === scope;
}

/** Persisted `savedAt` of a raw envelope, when present and well-formed. */
function envelopeSavedAt(raw: string): number | undefined {
  const parsed = parseEnvelope(raw);
  return parsed !== null && typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
    ? parsed.savedAt
    : undefined;
}

/**
 * Fail-closed clear epochs, keyed by base scope. A clear that cannot prove
 * every persisted row for its scope was deleted bumps the epoch: the old
 * effective scope becomes unreachable for every instance in this process
 * (see {@link OfflineCache.#syncEpochFromRegistry}), and the bump is also
 * persisted as a marker row so a fresh instance after reload adopts it
 * instead of resurrecting the old rows. Epoch 0 keeps the legacy
 * `<scope>:<key>` layout; epochs >= 1 use `<scope>#<epoch>:<key>`.
 */
const invalidatedEpochs = new Map<string, number>();
const EPOCH_MARKER_PREFIX = 'dirijen-offline-cache-epoch:';

function epochFloorForScope(scope: string): number {
  return invalidatedEpochs.get(scope) ?? 0;
}

function parseEpochMarker(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const epoch = Number(trimmed);
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null;
}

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
    invalidatedEpochs.set(this.#baseScope, next);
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
      if (epoch > floor) invalidatedEpochs.set(this.#baseScope, epoch);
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
    // claims entries that storage does not hold (and vice versa). An epoch
    // tombstone landing mid-persist orphans the row under the old scope:
    // never indexed, never readable by the new identity.
    try {
      await this.#withTimeout(this.#storage.set(storageKey, raw));
    } catch {
      return false;
    }
    if (this.#epoch !== epoch) return false;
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

const shellCaches = new Map<string, OfflineCache>();
let sharedShellStorage: KeyValueStoragePort | null = null;
let currentShellScope = OFFLINE_CACHE_DEFAULT_SCOPE;

function shellStorage(): KeyValueStoragePort {
  if (sharedShellStorage === null) sharedShellStorage = createOfflineCacheStorage();
  return sharedShellStorage;
}

function normalizeShellScope(scope: string | null | undefined): string {
  const trimmed = scope?.trim() ?? '';
  return trimmed === '' ? OFFLINE_CACHE_DEFAULT_SCOPE : trimmed;
}

/**
 * Process-wide shell cache (boot snapshot + session windows), keyed by scope.
 * With no argument it returns the current scope's cache — the legacy fixed
 * `'shell'` scope until production wiring (main.tsx) selects the
 * authenticated session's scope (see {@link setShellOfflineCacheScopeForSession});
 * pass an explicit scope to address one user's cache directly. The server
 * remains authoritative and revalidates on every load.
 */
export function shellOfflineCache(scope?: string): OfflineCache {
  const effective = scope === undefined ? currentShellScope : normalizeShellScope(scope);
  let cache = shellCaches.get(effective);
  if (cache === undefined) {
    cache = new OfflineCache(shellStorage(), { scope: effective });
    shellCaches.set(effective, cache);
  }
  return cache;
}

/** The scope no-argument {@link shellOfflineCache} currently resolves to. */
export function currentShellOfflineCacheScope(): string {
  return currentShellScope;
}

/**
 * Select the scope used by no-argument {@link shellOfflineCache} (a user id;
 * `null`/blank resets to the legacy `'shell'` scope). Returns the effective
 * scope. Switching alone does not delete the previous scope's entries —
 * entries stay invisible across scopes, and deletion is explicit.
 *
 * This is the legacy/manual setter. Production wiring (main.tsx) instead
 * derives the scope from the authenticated session — see
 * {@link setShellOfflineCacheScopeForSession} and
 * {@link rotateShellOfflineCacheScope} — so a scope is never reused across
 * identities by accident.
 */
export function setShellOfflineCacheScope(userId: string | null): string {
  currentShellScope = normalizeShellScope(userId);
  return currentShellScope;
}

/**
 * Derive the cache scope for a server-issued session id (e.g. the refresh
 * family's `sid` claim): `session:<percent-encoded id>`, stable across token
 * refreshes within the same login and distinct for every new login. Returns
 * `null` for blank/oversize ids (never store an opaque credential by
 * mistake); callers fall back to {@link rotateShellOfflineCacheScope}.
 */
export function offlineCacheScopeForSessionId(sessionId: string | null | undefined): string | null {
  const trimmed = sessionId?.trim() ?? '';
  if (trimmed === '') return null;
  const encoded = encodeURIComponent(trimmed);
  if (encoded.length > 128) return null;
  return `session:${encoded}`;
}

/**
 * Point no-argument {@link shellOfflineCache} at the given authenticated
 * session (see {@link offlineCacheScopeForSessionId}). Re-selecting the same
 * session is a no-op (same cache instance, persisted rows still cold-warm);
 * a blank/unusable id rotates to a fresh generation instead. Returns the
 * effective scope. Switching alone deletes nothing — main.tsx clears the
 * previous scope explicitly (bounded, fail-closed); even if that clear
 * fails, the previous identity's rows stay under its own scope.
 */
export function setShellOfflineCacheScopeForSession(sessionId: string | null | undefined): string {
  const derived = offlineCacheScopeForSessionId(sessionId);
  if (derived === null) return rotateShellOfflineCacheScope();
  currentShellScope = derived;
  return currentShellScope;
}

let shellGenerationCounter = 0;

/**
 * Rotate no-argument {@link shellOfflineCache} to a fresh opaque generation
 * scope that has never been used before in this process (counter + random,
 * so it cannot collide with a previous page lifetime's generation either).
 * Used on logout/expiry (previous identity must never paint again) and as
 * the fallback when no server session id is available. Returns the new scope.
 */
export function rotateShellOfflineCacheScope(): string {
  shellGenerationCounter += 1;
  let randomPart: string;
  try {
    randomPart = globalThis.crypto.randomUUID();
  } catch {
    randomPart = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
  currentShellScope = `anon-gen-${shellGenerationCounter}-${randomPart}`;
  return currentShellScope;
}

/**
 * Clear cached entries. With a scope argument, clears only that scope
 * (creating its cache if needed so persisted rows are removed too). Without
 * an argument (logout/expiry), clears the current scope, the legacy
 * `'shell'` scope, and every scope instantiated this session — one user's
 * cached rows must never paint for another.
 */
export async function clearShellOfflineCache(scope?: string): Promise<void> {
  if (scope !== undefined) {
    await shellOfflineCache(scope).clear();
    return;
  }
  await clearShellOfflineCaches(shellOfflineCacheScopes());
}

/**
 * Snapshot of every scope a no-argument {@link clearShellOfflineCache}
 * targets right now: the current scope, the legacy `'shell'` scope, and
 * every scope instantiated this session. Callers that rotate the current
 * scope and clear asynchronously (logout/expiry in main.tsx) snapshot first
 * so a fast next sign-in's scope can never be swept into the old identity's
 * clear.
 */
export function shellOfflineCacheScopes(): readonly string[] {
  return [...new Set<string>([currentShellScope, OFFLINE_CACHE_DEFAULT_SCOPE, ...shellCaches.keys()])];
}

/** Clear exactly the given scopes (plus the legacy `'shell'` scope), in parallel. */
export async function clearShellOfflineCaches(scopes: Iterable<string>): Promise<void> {
  const targets = new Set<string>(
    [OFFLINE_CACHE_DEFAULT_SCOPE, ...scopes].map((scope) => normalizeShellScope(scope)),
  );
  await Promise.all([...targets].map((target) => shellOfflineCache(target).clear()));
}

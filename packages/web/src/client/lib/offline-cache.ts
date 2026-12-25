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
 *
 * Implementation is split by responsibility: storage adapters live in
 * `./offline-cache/storage.ts`, envelope/epoch helpers in
 * `./offline-cache/envelope.ts`, the bounded cache in `./offline-cache/cache.ts`,
 * and process-wide shell scoping in `./offline-cache/shell.ts`.
 */

export {
  OFFLINE_CACHE_DEFAULT_MAX_BYTES,
  OFFLINE_CACHE_DEFAULT_MAX_ENTRIES,
  OFFLINE_CACHE_DEFAULT_SCOPE,
  OFFLINE_CACHE_DEFAULT_TIMEOUT_MS,
  OFFLINE_CACHE_SCHEMA_VERSION,
  OfflineCache,
  type OfflineCacheDecoder,
  type OfflineCacheOptions,
} from './offline-cache/cache.ts';
export {
  clearShellOfflineCache,
  clearShellOfflineCaches,
  currentShellOfflineCacheScope,
  offlineCacheScopeForSessionId,
  rotateShellOfflineCacheScope,
  setShellOfflineCacheScope,
  setShellOfflineCacheScopeForSession,
  shellOfflineCache,
  shellOfflineCacheScopes,
} from './offline-cache/shell.ts';
export {
  createOfflineCacheStorage,
  IndexedDbStorageAdapter,
  type KeyValueStoragePort,
  MemoryStorageAdapter,
} from './offline-cache/storage.ts';

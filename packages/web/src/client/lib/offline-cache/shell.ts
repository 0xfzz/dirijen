/**
 * Process-wide shell offline cache scoping and clearing.
 */

import { OFFLINE_CACHE_DEFAULT_SCOPE, OfflineCache } from './cache.ts';
import { createOfflineCacheStorage, type KeyValueStoragePort } from './storage.ts';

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

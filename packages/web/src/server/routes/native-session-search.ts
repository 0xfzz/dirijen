/**
 * On-demand native-session search across importable harness adapters for
 * `@session:` composer mentions, with short-lived per-adapter caching and
 * bounded per-adapter timeouts so slow CLIs never stall autocomplete.
 */
import type { Dirijen, NativeSessionInfo, SessionSearchHit } from '@dirijen/protocol';
import { Duration, Effect } from 'effect';

const NATIVE_LIST_CACHE_TTL_MS = 30_000;
const NATIVE_LIST_TIMEOUT_MS = 2_500;

interface CacheEntry {
  readonly expiresAt: number;
  readonly items: readonly NativeSessionInfo[];
}

export interface NativeSearchCache {
  readonly entries: Map<string, CacheEntry>;
  readonly inflight: Map<string, Promise<readonly NativeSessionInfo[]>>;
  /** Test/embedding override for the per-adapter list timeout. */
  readonly listTimeoutMs?: number;
}

export function createNativeSearchCache(listTimeoutMs?: number): NativeSearchCache {
  return {
    entries: new Map(),
    inflight: new Map(),
    ...(listTimeoutMs !== undefined ? { listTimeoutMs } : {}),
  };
}

function queryTerms(raw: string): string[] {
  const parts = raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part !== '');
  return [...new Set(parts)].slice(0, 12);
}

function compileRegex(pattern: string | undefined): RegExp | null {
  if (!pattern || pattern.length > 200) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

async function listNativeCached(
  dirijen: Dirijen,
  cache: NativeSearchCache,
  adapterId: string,
  cwd: string | undefined,
): Promise<readonly NativeSessionInfo[]> {
  const key = `${adapterId}|${cwd ?? ''}`;
  const now = Date.now();
  const cached = cache.entries.get(key);
  if (cached !== undefined && cached.expiresAt > now) return cached.items;

  const existing = cache.inflight.get(key);
  if (existing !== undefined) return existing;

  const promise = (async (): Promise<readonly NativeSessionInfo[]> => {
    try {
      const listed = await Effect.runPromise(
        Effect.tryPromise({
          try: () => dirijen.adapters.listNative(adapterId, cwd !== undefined ? { cwd } : undefined),
          catch: (error) => error,
        }).pipe(
          Effect.catchCause(() => Effect.succeed([] as readonly NativeSessionInfo[])),
          Effect.timeoutOrElse({
            duration: Duration.millis(cache.listTimeoutMs ?? NATIVE_LIST_TIMEOUT_MS),
            orElse: () => Effect.succeed([] as readonly NativeSessionInfo[]),
          }),
        ),
      );
      cache.entries.set(key, {
        expiresAt: Date.now() + NATIVE_LIST_CACHE_TTL_MS,
        items: listed,
      });
      return listed;
    } finally {
      cache.inflight.delete(key);
    }
  })();

  cache.inflight.set(key, promise);
  return promise;
}

/**
 * Search un-imported native sessions from importable harness adapters.
 * Sessions already imported into Dirijen (`adapterId + nativeId`) are skipped
 * because `dirijen.sessions.search` already indexes and returns them.
 */
export async function searchNativeSessions(input: {
  readonly dirijen: Dirijen;
  readonly cache: NativeSearchCache;
  readonly q: string;
  readonly adapterId?: string;
  readonly cwd?: string;
  readonly mode?: 'keyword' | 'regex';
  readonly pattern?: string;
  readonly limit?: number;
}): Promise<SessionSearchHit[]> {
  if (
    typeof input.dirijen.adapters?.list !== 'function' ||
    typeof input.dirijen.adapters?.listNative !== 'function' ||
    typeof input.dirijen.sessions?.list !== 'function'
  ) {
    return [];
  }

  const adapters = await input.dirijen.adapters.list().catch(() => []);
  const importable = adapters.filter(
    (info) =>
      info.session?.importable === true &&
      info.capabilities?.resume === true &&
      (input.adapterId === undefined || info.id === input.adapterId),
  );
  if (importable.length === 0) return [];

  const existingSessions = await input.dirijen.sessions.list().catch(() => []);
  const importedKeys = new Set<string>();
  for (const session of existingSessions) {
    if (session.nativeId) importedKeys.add(`${session.adapterId}\0${session.nativeId}`);
  }

  const regex = input.mode === 'regex' ? compileRegex(input.pattern ?? input.q) : null;
  if (input.mode === 'regex' && regex === null) return [];
  const terms = queryTerms(input.q);
  if (regex === null && terms.length === 0) return [];

  const lists = await Promise.all(
    importable.map(async (info) => ({
      adapterId: info.id,
      items: await listNativeCached(input.dirijen, input.cache, info.id, input.cwd),
    })),
  );

  const hits: SessionSearchHit[] = [];
  for (const { adapterId, items } of lists) {
    for (const native of items) {
      if (importedKeys.has(`${adapterId}\0${native.nativeId}`)) continue;
      if (input.cwd !== undefined && native.cwd !== input.cwd) continue;
      const title = native.title?.trim() ?? '';
      const haystack = `${title} ${native.nativeId} ${native.cwd ?? ''} ${adapterId}`.toLowerCase();
      let score = 0;
      if (regex !== null) {
        if (!regex.test(haystack)) continue;
        score = title !== '' && regex.test(title) ? 2 : 1;
      } else {
        const matched = terms.filter((term) => haystack.includes(term));
        if (matched.length === 0) continue;
        const titleLower = title.toLowerCase();
        const titleHits = terms.filter((term) => titleLower.includes(term)).length;
        score = matched.length + titleHits * 0.75 + (matched.length === terms.length ? 1 : 0);
      }
      const excerptParts = [`${adapterId} native session`, ...(native.cwd ? [native.cwd] : [])];
      hits.push({
        sessionId: `native:${adapterId}:${native.nativeId}`,
        adapterId,
        title: title !== '' ? title : null,
        cwd: native.cwd ?? '',
        updatedAt: native.updatedAt ?? 0,
        nativeId: native.nativeId,
        score,
        snippets: [{ seq: 0, role: 'session', excerpt: excerptParts.join(' · ') }],
      });
    }
  }

  const limit = Math.min(50, Math.max(1, Math.floor(input.limit ?? 10)));
  return hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt).slice(0, limit);
}

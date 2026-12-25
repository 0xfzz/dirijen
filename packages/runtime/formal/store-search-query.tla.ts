/**
 * DIRECT — exercises `packages/runtime/src/store-search-query.ts`
 * (`runSessionSearch`, `collectRecallStats`) with fake sessions and SQL
 * statements: keyword fallback metadata/chunk scan, FTS-first queries with
 * AND/expanded/OR fallback, regex search over chunks/metadata, filters, limit
 * clamping, warning fail-open, and diagnostics.
 *
 * State: search mode, query shape, limit preset, filter preset, FTS/chunk
 * backend shape, and diagnostics fault mode.
 * Bounds: 2 sessions, 4 query presets, 4 limit presets, 4 filters, 4 backends,
 * 3 diagnostics presets.
 * Properties: regex mode searches chunks (or metadata) with the shared safe
 * matcher and respects filters/limits; empty/no-term keyword queries return
 * recency-ordered sessions respecting filters and the clamped limit; FTS hits
 * respect filters and limit; chunk/metadata fallback scores and sorts as
 * specified; thrown FTS calls warn once and fall back; diagnostics maps count,
 * version, and sources with fail-open catches.
 * Exclusions: real SQLite FTS5 tokenizer/ranking, actual SQL text, snippet
 * excerpt formatting (covered by store-search.tla.ts).
 * @covers packages/runtime/src/store-search-query.ts
 */
import type { Session, SessionSearchQuery } from '@dirijen/protocol';
import { collectRecallStats, runSessionSearch } from '../src/store-search-query.ts';

type Mode = 'keyword' | 'regex';
type QueryKind = 'empty' | 'none' | 'foo' | 'Foo';
type LimitKind = 'default' | 'zero' | 'large' | 'three';
type FilterKind = 'none' | 'adapter' | 'exclude' | 'cwd';
type BackendKind = 'metadata' | 'chunks' | 'fts' | 'fts_throw';
type StatsKind = 'no_db' | 'rows' | 'throw';

let mode: Mode = 'keyword';
let queryKind: QueryKind = 'foo';
let limitKind: LimitKind = 'default';
let filterKind: FilterKind = 'none';
let backendKind: BackendKind = 'metadata';
let statsKind: StatsKind = 'no_db';

export const chooseSearch = (
  nextMode: Mode,
  nextQuery: QueryKind,
  nextLimit: LimitKind,
  nextFilter: FilterKind,
) => {
  mode = nextMode;
  queryKind = nextQuery;
  limitKind = nextLimit;
  filterKind = nextFilter;
};

export const chooseBackend = (next: BackendKind, nextStats: StatsKind) => {
  backendKind = next;
  statsKind = nextStats;
};

const sessionOf = (
  id: string,
  adapterId: string,
  cwd: string,
  updatedAt: number,
  title: string,
  nativeId: string | null = null,
): Session =>
  ({
    id,
    adapterId,
    cwd,
    updatedAt,
    title,
    nativeId,
    state: 'idle',
    parentSessionId: null,
    pendingAttention: [],
  }) as unknown as Session;

const sessionsMap = (): Map<string, Session> =>
  new Map([
    ['s1', sessionOf('s1', 'a1', '/work', 5, 'Foo title')],
    ['s2', sessionOf('s2', 'a2', '/other', 9, 'Bar title')],
  ]);

const queryOf = (): SessionSearchQuery => {
  const q = queryKind === 'empty' || queryKind === 'none' ? (queryKind === 'none' ? '***' : '') : queryKind;
  const limit =
    limitKind === 'default' ? undefined : limitKind === 'zero' ? 0 : limitKind === 'large' ? 60 : 3;
  const filter =
    filterKind === 'adapter'
      ? { adapterId: 'a1' }
      : filterKind === 'exclude'
        ? { excludeSessionId: 's2' }
        : filterKind === 'cwd'
          ? { cwd: '/work' }
          : {};
  return {
    mode,
    q,
    ...(mode === 'regex' ? { pattern: '[Ff]oo' } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...filter,
  } as SessionSearchQuery;
};

const expectedLimit = (): number => {
  if (limitKind === 'default') return 10;
  if (limitKind === 'zero') return 1;
  if (limitKind === 'large') return 50;
  return 3;
};

const shouldInclude = (session: Session): boolean => {
  if (filterKind === 'adapter') return session.adapterId === 'a1';
  if (filterKind === 'exclude') return session.id !== 's2';
  if (filterKind === 'cwd') return session.cwd === '/work';
  return true;
};

type FakeRow = { session_id: string; seq: number; role: string; body: string; rank: number; content: string };

const makeDeps = (warnings: { count: number }): Record<string, unknown> => {
  const sessions = sessionsMap();
  const metadataOnly = backendKind === 'metadata';
  const chunkRows: FakeRow[] = [
    { session_id: 's1', seq: 1, role: 'assistant', body: 'foo foo', rank: 0, content: 'foo foo body' },
    { session_id: 's2', seq: 2, role: 'assistant', body: 'bar foo', rank: 0, content: 'bar foo body' },
  ];
  const ftsRows: FakeRow[] = [
    { session_id: 's1', seq: 1, role: 'assistant', body: 'foo body', rank: -1.5, content: 'foo body' },
    { session_id: 's2', seq: 2, role: 'assistant', body: 'foo other', rank: -0.5, content: 'foo other' },
  ];
  const searchStmt =
    backendKind === 'fts' || backendKind === 'fts_throw'
      ? {
          all: (match: string, fetchLimit: number) => {
            if (backendKind === 'fts_throw') throw new Error('fts unavailable');
            if (!match.includes('foo')) return [];
            return ftsRows.slice(0, fetchLimit);
          },
        }
      : null;
  const chunkListStmt = metadataOnly
    ? null
    : {
        all: () => chunkRows,
      };
  const db = searchStmt !== null || chunkListStmt !== null ? {} : null;
  return {
    sessions,
    db,
    searchStmt,
    chunkListStmt,
    logWarning: () => {
      warnings.count += 1;
    },
  };
};

export const searchResultsRespectContract = () => {
  const warnings = { count: 0 };
  const deps = makeDeps(warnings);
  const hits = runSessionSearch(deps as never, queryOf());
  if (mode === 'regex') {
    const ids = hits.map((hit) => hit.sessionId);
    if (warnings.count !== 0) return false;
    if (
      !hits.every((hit) => {
        const member = sessionsMap().get(hit.sessionId);
        return member !== undefined && shouldInclude(member);
      })
    )
      return false;
    if (hits.length > expectedLimit()) return false;
    if (backendKind === 'metadata') {
      const expected = ['s1'];
      return ids.length === expected.length && ids.every((id, index) => id === expected[index]);
    }
    const expectedAll =
      filterKind === 'adapter'
        ? ['s1']
        : filterKind === 'exclude'
          ? ['s1']
          : filterKind === 'cwd'
            ? ['s1']
            : ['s2', 's1'];
    const expected = expectedAll.slice(0, expectedLimit());
    return ids.length === expected.length && ids.every((id, index) => id === expected[index]);
  }
  if (queryKind === 'empty' || queryKind === 'none') {
    const expected = [...sessionsMap().values()]
      .filter(shouldInclude)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, expectedLimit())
      .map((session) => session.id);
    return (
      hits.length === expected.length &&
      hits.every((hit, index) => hit.sessionId === expected[index] && hit.score === 0) &&
      hits.every((hit) => {
        const member = sessionsMap().get(hit.sessionId);
        return member !== undefined && shouldInclude(member);
      })
    );
  }
  if (hits.length > expectedLimit()) return false;
  if (
    !hits.every((hit) => {
      const member = sessionsMap().get(hit.sessionId);
      return member !== undefined && shouldInclude(member);
    })
  ) {
    return false;
  }
  if (backendKind === 'fts_throw') {
    if (warnings.count !== 1) return false;
    if (hits.length === 0 || hits[0]?.sessionId !== 's1') return false;
    if (filterKind === 'none') {
      return expectedLimit() === 1 ? hits.length === 1 : hits.length === 2 && hits[1]?.sessionId === 's2';
    }
    return hits.length === 1;
  }
  if (backendKind === 'fts') {
    if (warnings.count !== 0) return false;
    const expected = filterKind === 'none' && expectedLimit() > 1 ? ['s1', 's2'] : ['s1'];
    return hits.length === expected.length && hits.every((hit, index) => hit.sessionId === expected[index]);
  }
  if (backendKind === 'chunks') {
    if (warnings.count !== 0) return false;
    const ids = hits.map((hit) => hit.sessionId);
    return ids.includes('s1') && (filterKind === 'none' || ids.length === 1);
  }
  return warnings.count === 0 && hits.length >= 1 && hits[0]?.sessionId === 's1';
};

export const recallStatsReportsConfiguration = () => {
  const sessions = sessionsMap();
  let db: unknown = null;
  if (statsKind === 'rows') {
    db = {
      prepare: (sql: string) => {
        if (
          sql.includes('COUNT(*) AS n FROM core_search_chunks\n') ||
          sql.includes('FROM core_search_chunks')
        ) {
          if (sql.includes('GROUP BY source')) {
            return {
              all: () => [
                { source: 'dirijen-log', n: 7 },
                { source: 'native:a1', n: 2 },
              ],
            };
          }
          return { get: () => ({ n: 9 }) };
        }
        if (sql.includes('search_index_version')) return { get: () => ({ value: '2' }) };
        return { all: () => [], get: () => undefined };
      },
    };
  } else if (statsKind === 'throw') {
    db = {
      prepare: () => ({
        get: () => {
          throw new Error('missing table');
        },
        all: () => [],
      }),
    };
  }
  const stats = collectRecallStats(db as never, sessions.size);
  if (statsKind === 'no_db') {
    return stats.sessions === 2 && stats.chunks === 0 && stats.sources === undefined;
  }
  if (statsKind === 'rows') {
    return (
      stats.sessions === 2 &&
      stats.chunks === 9 &&
      stats.indexVersion === 2 &&
      stats.sources?.['dirijen-log'] === 7 &&
      stats.sources?.['native:a1'] === 2
    );
  }
  return stats.sessions === 2 && stats.chunks === 0 && stats.sources === undefined;
};

import type { SqlDatabase, SqlStatement } from '@dirijen/platform';
import type {
  RecallStats,
  Session,
  SessionSearchHit,
  SessionSearchQuery,
  SessionSnippet,
} from '@dirijen/protocol';
import { resolveSearchLimits, type SearchLimits } from './config/limits.ts';
import { type RecallPolicy, resolveRecallPolicy } from './recall/config.ts';
import { matchesSessionSearchQuery } from './session-filter.ts';
import { STORE_SQL } from './store/queries.ts';
import { excerptAround, expandedQueryTerms, queryTerms } from './text.ts';
import { compileSafePattern } from './views/lower.ts';

export interface SessionSearchDeps {
  readonly sessions: ReadonlyMap<string, Session>;
  readonly db: SqlDatabase | null;
  readonly searchStmt: SqlStatement | null;
  readonly chunkListStmt: SqlStatement | null;
  readonly logWarning: (message: string, error: unknown) => void;
}

export interface SessionSearchOptions {
  readonly recallPolicy?: Partial<RecallPolicy>;
  readonly searchLimits?: Partial<SearchLimits>;
}

interface SearchRow {
  session_id: string;
  seq: number;
  role: string;
  body: string;
  rank: number;
}

interface ChunkRow {
  session_id: string;
  seq: number;
  role: string;
  content: string;
}

function clampLimit(limit: number | undefined, recall: RecallPolicy): number {
  const raw = limit !== undefined && Number.isFinite(limit) ? Math.floor(limit) : recall.keywordDefaultLimit;
  return Math.min(recall.keywordMaxLimit, Math.max(1, raw));
}

function toHit(session: Session, score: number, snippets: SessionSnippet[]): SessionSearchHit {
  return {
    sessionId: session.id,
    adapterId: session.adapterId,
    title: session.title ?? null,
    cwd: session.cwd,
    updatedAt: session.updatedAt,
    nativeId: session.nativeId ?? null,
    score,
    snippets,
  };
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0;
  let total = 0;
  let pos = haystack.indexOf(needle);
  while (pos !== -1) {
    total += 1;
    pos = haystack.indexOf(needle, pos + needle.length);
  }
  return total;
}

/** FTS-first session search with regex, chunk-scan, and metadata fallbacks. */
export function runSessionSearch(
  deps: SessionSearchDeps,
  query: SessionSearchQuery,
  options: SessionSearchOptions = {},
): SessionSearchHit[] {
  const { sessions, db, searchStmt, chunkListStmt, logWarning } = deps;
  const RECALL = resolveRecallPolicy(options.recallPolicy);
  const SEARCH = resolveSearchLimits(options.searchLimits);
  const limit = clampLimit(query.limit, RECALL);
  const matchesFilters = (session: Session): boolean => matchesSessionSearchQuery(session, query);

  const recent = (): SessionSearchHit[] =>
    [...sessions.values()]
      .filter(matchesFilters)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((session) => toHit(session, 0, []));

  if (query.mode === 'regex' || (query.mode === undefined && query.pattern !== undefined)) {
    return regexSessionSearch({ sessions, chunkListStmt }, query, limit, RECALL);
  }

  const rawQuery = query.q ?? '';
  if (rawQuery.trim() === '') return recent();
  const terms = queryTerms(rawQuery, {
    minLength: 1,
    maxTerms: Number.MAX_SAFE_INTEGER,
  });
  if (terms.length === 0) return recent();
  const expanded = expandedQueryTerms(rawQuery);

  // Primary path: the FTS5 index, when this database has one. A plain
  // quoted-term MATCH (verified against the bundled SQLite builds);
  // AND first, OR as the wider net when nothing satisfies every term.
  const stmt = searchStmt;
  if (stmt && db) {
    try {
      const quoted = terms.map((term) => `"${term.replace(/"/g, '""')}"`);
      const fetchLimit = Math.min(SEARCH.ftsFetchLimitCap, limit * SEARCH.ftsFetchLimitMultiplier);
      const runFts = (match: string): SessionSearchHit[] => {
        const rows = stmt.all(match, fetchLimit) as SearchRow[];
        const grouped = new Map<string, { session: Session; bestRank: number; rows: SearchRow[] }>();
        for (const row of rows) {
          const session = sessions.get(row.session_id);
          if (!session || !matchesFilters(session)) continue;
          const existing = grouped.get(row.session_id);
          if (!existing) grouped.set(row.session_id, { session, bestRank: row.rank, rows: [row] });
          else existing.rows.push(row);
        }
        return [...grouped.values()]
          .sort((a, b) => a.bestRank - b.bestRank)
          .slice(0, limit)
          .map(({ session, bestRank, rows: groupedRows }) =>
            toHit(
              session,
              Math.round(-bestRank * 10000) / 10000,
              groupedRows
                .slice(0, RECALL.maxSnippetsPerHit)
                .map((row) => ({ seq: row.seq, role: row.role, excerpt: excerptAround(row.body, terms) })),
            ),
          );
      };
      // AND first; identifier-expanded AND next; OR widens the net when no
      // filtered session satisfies every term (e.g. the current session
      // matched all terms but was excluded).
      const andHits = runFts(quoted.join(' '));
      if (andHits.length > 0) return andHits;
      const expandedQuoted = expanded.map((term) => `"${term.replace(/"/g, '""')}"`);
      if (expandedQuoted.length > quoted.length) {
        const expandedHits = runFts(expandedQuoted.join(' '));
        if (expandedHits.length > 0) return expandedHits;
      }
      const orHits = runFts(expandedQuoted.join(' OR '));
      if (orHits.length > 0) return orHits;
    } catch (error) {
      logWarning('FTS search failed; falling back to a chunk scan', error);
    }
  }

  const scoreText = (lower: string): number =>
    terms.reduce((total, term) => total + countOccurrences(lower, term.toLowerCase()), 0);

  // Fallback: a plain scan over the chunk table (or, with no chunks at
  // all, over session metadata), scored by substring occurrences.
  const fallbackHits = (): SessionSearchHit[] => {
    if (!chunkListStmt) {
      const scored = [...sessions.values()]
        .filter(matchesFilters)
        .map((session) => {
          const text = `${session.title ?? ''} ${session.cwd} ${session.adapterId}`;
          const score = scoreText(text.toLowerCase());
          return { session, score, text };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || b.session.updatedAt - a.session.updatedAt)
        .slice(0, limit);
      return scored.map(({ session, score, text }) =>
        toHit(session, score, [{ seq: 0, role: 'session', excerpt: excerptAround(text, terms) }]),
      );
    }
    const grouped = new Map<string, { session: Session; score: number; snippets: SessionSnippet[] }>();
    for (const row of chunkListStmt.all() as ChunkRow[]) {
      const session = sessions.get(row.session_id);
      if (!session || !matchesFilters(session)) continue;
      const score = scoreText(row.content.toLowerCase());
      if (score === 0) continue;
      const existing = grouped.get(row.session_id);
      if (existing) {
        existing.score += score;
        if (existing.snippets.length < RECALL.maxSnippetsPerHit) {
          existing.snippets.push({
            seq: row.seq,
            role: row.role,
            excerpt: excerptAround(row.content, terms),
          });
        }
      } else {
        grouped.set(row.session_id, {
          session,
          score,
          snippets: [{ seq: row.seq, role: row.role, excerpt: excerptAround(row.content, terms) }],
        });
      }
    }
    return [...grouped.values()]
      .sort((a, b) => b.score - a.score || b.session.updatedAt - a.session.updatedAt)
      .slice(0, limit)
      .map(({ session, score, snippets }) => toHit(session, score, snippets));
  };
  return fallbackHits();
}

/**
 * Regex search over indexed chunks (or session metadata when no chunk table
 * exists), using the same safe-pattern compiler and excerpt rules as recall.
 */
function regexSessionSearch(
  deps: Pick<SessionSearchDeps, 'sessions' | 'chunkListStmt'>,
  query: SessionSearchQuery,
  limit: number,
  RECALL: RecallPolicy,
): SessionSearchHit[] {
  const { sessions, chunkListStmt } = deps;
  const patternText = query.pattern ?? query.q ?? '';
  const regex = compileSafePattern(patternText);
  const terms = queryTerms(patternText.replace(/[\\^$.*+?()[\]{}|]/g, ' '));
  const filters = (session: Session): boolean =>
    matchesSessionSearchQuery(session, query, {
      useScope: query.scope !== undefined,
      normalizeCwd: true,
    });
  const candidates = [...sessions.values()]
    .filter(filters)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, RECALL.regexCandidateLimit);

  const chunksBySession = new Map<string, ChunkRow[]>();
  if (chunkListStmt) {
    for (const row of chunkListStmt.all() as ChunkRow[]) {
      const rows = chunksBySession.get(row.session_id);
      if (rows) rows.push(row);
      else chunksBySession.set(row.session_id, [row]);
    }
  }

  const hits: SessionSearchHit[] = [];
  for (const session of candidates) {
    const rows = chunksBySession.get(session.id);
    const snippets: SessionSnippet[] = [];
    let score = 0;
    if (rows !== undefined && rows.length > 0) {
      for (const row of rows) {
        for (const line of row.content.split('\n')) {
          regex.lastIndex = 0;
          if (!regex.test(line)) continue;
          score += 1;
          if (snippets.length < RECALL.maxSnippetsPerHit) {
            snippets.push({
              seq: row.seq,
              role: row.role,
              excerpt: excerptAround(line, terms),
            });
          }
        }
      }
    } else if (chunkListStmt === null) {
      const line = `${session.title ?? ''} ${session.cwd} ${session.adapterId}`;
      regex.lastIndex = 0;
      if (regex.test(line)) {
        score = 1;
        snippets.push({
          seq: 0,
          role: 'session',
          excerpt: excerptAround(line, terms),
        });
      }
    }
    if (score === 0) continue;
    if (query.minScore !== undefined && score < query.minScore) continue;
    hits.push(toHit(session, score, snippets));
  }
  return hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt).slice(0, limit);
}

/** Read the recall index diagnostics for the SQLite store. */
export function collectRecallStats(db: SqlDatabase | null, sessionCount: number): RecallStats {
  let chunks = 0;
  let indexVersion: number | undefined;
  const sources: Record<string, number> = {};
  if (db) {
    try {
      const countRow = db.prepare(STORE_SQL.countSearchChunks).get() as { n?: number } | undefined;
      chunks = countRow?.n ?? 0;
    } catch {
      /* table absent on a legacy database */
    }
    try {
      const versionRow = db.prepare(STORE_SQL.searchIndexVersion).get() as { value?: string } | undefined;
      if (versionRow?.value !== undefined) {
        const parsed = Number(versionRow.value);
        if (Number.isFinite(parsed)) indexVersion = parsed;
      }
    } catch {
      /* meta table absent on a legacy database */
    }
    try {
      const rows = db
        .prepare('SELECT source, COUNT(*) AS n FROM core_search_chunks GROUP BY source')
        .all() as Array<{ source?: string; n?: number }>;
      for (const row of rows) {
        if (typeof row.source === 'string') sources[row.source] = row.n ?? 0;
      }
    } catch {
      if (chunks > 0) sources['dirijen-log'] = chunks;
    }
  }
  return {
    sessions: sessionCount,
    chunks,
    ...(indexVersion !== undefined ? { indexVersion } : {}),
    ...(Object.keys(sources).length > 0 ? { sources } : {}),
  };
}

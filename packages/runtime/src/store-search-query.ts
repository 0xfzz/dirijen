import type { SqlDatabase, SqlStatement } from '@dirijen/platform';
import type { RecallStats, Session, SessionSearchHit, SessionSearchQuery } from '@dirijen/protocol';
import { resolveSearchLimits, type SearchLimits } from './config/limits.ts';
import { type RecallPolicy, resolveRecallPolicy } from './recall/config.ts';
import { matchesSessionSearchQuery } from './session-filter.ts';
import { STORE_SQL } from './store/queries.ts';
import type { SearchTextSource } from './store/search-text.ts';
import { countOccurrences, metaLine, regexSessionSearch, scanHits, toHit } from './store/stored-search.ts';
import { excerptAround, expandedQueryTerms, queryTerms } from './text.ts';

export interface SessionSearchDeps {
  readonly sessions: ReadonlyMap<string, Session>;
  readonly db: SqlDatabase | null;
  readonly searchStmt: SqlStatement | null;
  /** Text still stored for search; `null` for a database with none. */
  readonly texts: SearchTextSource | null;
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
  rank: number;
}

function clampLimit(limit: number | undefined, recall: RecallPolicy): number {
  const raw = limit !== undefined && Number.isFinite(limit) ? Math.floor(limit) : recall.keywordDefaultLimit;
  return Math.min(recall.keywordMaxLimit, Math.max(1, raw));
}

/** FTS-first session search with regex, stored-text scan, and metadata fallbacks. */
export function runSessionSearch(
  deps: SessionSearchDeps,
  query: SessionSearchQuery,
  options: SessionSearchOptions = {},
): SessionSearchHit[] {
  const { sessions, db, searchStmt, texts, logWarning } = deps;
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
    return regexSessionSearch({ sessions, texts }, query, limit, RECALL);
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
              groupedRows.slice(0, RECALL.maxSnippetsPerHit).map((row) => ({
                seq: row.seq,
                role: row.role,
                // Empty when only the harness has the text; recall fills it in.
                excerpt: excerptAround(
                  row.seq === 0 ? metaLine(session) : (texts?.textAt(session.id, row.seq) ?? ''),
                  terms,
                ),
              })),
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
      // The index holds words, not text, so partial words match by prefix.
      const prefixHits = runFts(expandedQuoted.map((term) => `${term}*`).join(' OR '));
      if (prefixHits.length > 0) return prefixHits;
      return metadataHits();
    } catch (error) {
      logWarning('FTS search failed; falling back to a scan', error);
    }
  }

  return texts === null
    ? metadataHits()
    : scanHits(texts, { sessions, matches: matchesFilters, score: scoreText, terms, limit, policy: RECALL });

  function scoreText(lower: string): number {
    return terms.reduce((total, term) => total + countOccurrences(lower, term.toLowerCase()), 0);
  }

  /** Substring match on session metadata, scored by occurrences. */
  function metadataHits(): SessionSearchHit[] {
    return [...sessions.values()]
      .filter(matchesFilters)
      .map((session) => {
        const text = `${session.title ?? ''} ${session.cwd} ${session.adapterId}`;
        return { session, score: scoreText(text.toLowerCase()), text };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || b.session.updatedAt - a.session.updatedAt)
      .slice(0, limit)
      .map(({ session, score, text }) =>
        toHit(session, score, [{ seq: 0, role: 'session', excerpt: excerptAround(text, terms) }]),
      );
  }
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
    if (chunks > 0) sources['dirijen-log'] = chunks;
  }
  return {
    sessions: sessionCount,
    chunks,
    ...(indexVersion !== undefined ? { indexVersion } : {}),
    ...(Object.keys(sources).length > 0 ? { sources } : {}),
  };
}

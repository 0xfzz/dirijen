import type { SqlDatabase, SqlStatement } from '@dirijen/platform';
import type {
  RecallStats,
  Session,
  SessionSearchHit,
  SessionSearchQuery,
  SessionSnippet,
} from '@dirijen/protocol';
import { excerpt } from './store-search.ts';

export interface SessionSearchDeps {
  readonly sessions: ReadonlyMap<string, Session>;
  readonly db: SqlDatabase | null;
  readonly searchStmt: SqlStatement | null;
  readonly chunkListStmt: SqlStatement | null;
  readonly logWarning: (message: string, error: unknown) => void;
}

/** FTS-first session search with a chunk-scan fallback. */
export function runSessionSearch(deps: SessionSearchDeps, query: SessionSearchQuery): SessionSearchHit[] {
  const { sessions, db, searchStmt, chunkListStmt, logWarning } = deps;

  const rawLimit = query.limit !== undefined && Number.isFinite(query.limit) ? Math.floor(query.limit) : 10;
  const limit = Math.min(50, Math.max(1, rawLimit));
  const matchesFilters = (session: Session): boolean =>
    (query.adapterId === undefined || session.adapterId === query.adapterId) &&
    (query.cwd === undefined || session.cwd === query.cwd) &&
    (query.excludeSessionId === undefined || session.id !== query.excludeSessionId);
  const toHit = (session: Session, score: number, snippets: SessionSnippet[]): SessionSearchHit => ({
    sessionId: session.id,
    adapterId: session.adapterId,
    title: session.title ?? null,
    cwd: session.cwd,
    updatedAt: session.updatedAt,
    nativeId: session.nativeId ?? null,
    score,
    snippets,
  });
  const recent = (): SessionSearchHit[] =>
    [...sessions.values()]
      .filter(matchesFilters)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((session) => toHit(session, 0, []));

  const rawQuery = query.q ?? '';
  if (query.mode === 'regex') return [];
  if (rawQuery.trim() === '') return recent();
  const terms = rawQuery.match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (terms.length === 0) return recent();
  const expanded = [
    ...new Set(
      terms.flatMap((term) => {
        const parts = term
          .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
          .split(/[_\s]+/)
          .filter((part) => part !== '');
        return parts.length > 0 ? [term, ...parts] : [term];
      }),
    ),
  ];

  // Primary path: the FTS5 index, when this database has one. A plain
  // quoted-term MATCH (verified against the bundled SQLite builds);
  // AND first, OR as the wider net when nothing satisfies every term.
  const stmt = searchStmt;
  if (stmt && db) {
    try {
      interface SearchRow {
        session_id: string;
        seq: number;
        role: string;
        body: string;
        rank: number;
      }
      const quoted = terms.map((term) => `"${term.replace(/"/g, '""')}"`);
      const fetchLimit = Math.min(500, limit * 10);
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
                .slice(0, 3)
                .map((row) => ({ seq: row.seq, role: row.role, excerpt: excerpt(row.body, terms) })),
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

  const countTerm = (haystack: string, needle: string): number => {
    if (needle === '') return 0;
    let total = 0;
    let pos = haystack.indexOf(needle);
    while (pos !== -1) {
      total += 1;
      pos = haystack.indexOf(needle, pos + needle.length);
    }
    return total;
  };
  const scoreText = (lower: string): number =>
    terms.reduce((total, term) => total + countTerm(lower, term.toLowerCase()), 0);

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
        toHit(session, score, [{ seq: 0, role: 'session', excerpt: excerpt(text, terms) }]),
      );
    }
    interface ChunkRow {
      session_id: string;
      seq: number;
      role: string;
      content: string;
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
        if (existing.snippets.length < 3) {
          existing.snippets.push({
            seq: row.seq,
            role: row.role,
            excerpt: excerpt(row.content, terms),
          });
        }
      } else {
        grouped.set(row.session_id, {
          session,
          score,
          snippets: [{ seq: row.seq, role: row.role, excerpt: excerpt(row.content, terms) }],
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

/** Read the recall index diagnostics for the SQLite store. */
export function collectRecallStats(db: SqlDatabase | null, sessionCount: number): RecallStats {
  let chunks = 0;
  let indexVersion: number | undefined;
  const sources: Record<string, number> = {};
  if (db) {
    try {
      const countRow = db.prepare('SELECT COUNT(*) AS n FROM core_search_chunks').get() as
        | { n?: number }
        | undefined;
      chunks = countRow?.n ?? 0;
    } catch {
      /* table absent on a legacy database */
    }
    try {
      const versionRow = db.prepare("SELECT value FROM core_meta WHERE key = 'search_index_version'").get() as
        | { value?: string }
        | undefined;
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

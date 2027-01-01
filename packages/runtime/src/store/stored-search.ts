/**
 * Searches that need no word index: the scan used when FTS is unavailable and
 * regex search, both over the text Dirijen still stores plus session metadata.
 */
import type { Session, SessionSearchHit, SessionSearchQuery, SessionSnippet } from '@dirijen/protocol';
import type { RecallPolicy } from '../recall/config.ts';
import { matchesSessionSearchQuery } from '../session-filter.ts';
import { excerptAround, queryTerms } from '../text.ts';
import { compileSafePattern } from '../views/lower.ts';
import type { SearchTextSource, StoredRow } from './search-text.ts';

export function toHit(session: Session, score: number, snippets: SessionSnippet[]): SessionSearchHit {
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

export function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0;
  let total = 0;
  let pos = haystack.indexOf(needle);
  while (pos !== -1) {
    total += 1;
    pos = haystack.indexOf(needle, pos + needle.length);
  }
  return total;
}

/** The line every session is findable by, whatever else is stored. */
export const metaLine = (session: Session): string => [session.title, session.cwd].filter(Boolean).join(' ');

const storedRows = (texts: SearchTextSource, session: Session): StoredRow[] => [
  { session_id: session.id, seq: 0, role: 'session', block_type: 'session', content: metaLine(session) },
  ...texts.rowsOf(session.id).filter((row) => row.seq !== 0),
];

/** Without a usable index: scan stored text, one session at a time. */
export function scanHits(
  source: SearchTextSource,
  opts: {
    readonly sessions: ReadonlyMap<string, Session>;
    readonly matches: (session: Session) => boolean;
    readonly score: (lowerCased: string) => number;
    readonly terms: string[];
    readonly limit: number;
    readonly policy: RecallPolicy;
  },
): SessionSearchHit[] {
  const hits: Array<{ session: Session; score: number; snippets: SessionSnippet[] }> = [];
  for (const session of opts.sessions.values()) {
    if (!opts.matches(session)) continue;
    let score = 0;
    const snippets: SessionSnippet[] = [];
    for (const row of storedRows(source, session)) {
      const found = opts.score(row.content.toLowerCase());
      if (found === 0) continue;
      score += found;
      if (snippets.length < opts.policy.maxSnippetsPerHit) {
        snippets.push({ seq: row.seq, role: row.role, excerpt: excerptAround(row.content, opts.terms) });
      }
    }
    if (score > 0) hits.push({ session, score, snippets });
  }
  return hits
    .sort((a, b) => b.score - a.score || b.session.updatedAt - a.session.updatedAt)
    .slice(0, opts.limit)
    .map(({ session, score, snippets }) => toHit(session, score, snippets));
}

/** Lines of `rows` the pattern matches: how many, and the first few. */
function matchLines(
  rows: ReadonlyArray<{ seq: number; role: string; content: string }>,
  regex: RegExp,
  terms: string[],
  maxSnippets: number,
): { score: number; snippets: SessionSnippet[] } {
  const snippets: SessionSnippet[] = [];
  let score = 0;
  for (const row of rows) {
    for (const line of row.content.split('\n')) {
      regex.lastIndex = 0;
      if (!regex.test(line)) continue;
      score += 1;
      if (snippets.length < maxSnippets) {
        snippets.push({ seq: row.seq, role: row.role, excerpt: excerptAround(line, terms) });
      }
    }
  }
  return { score, snippets };
}

/**
 * Regex search over stored text and session metadata, using the same safe-pattern compiler and excerpt rules as recall.
 */
export function regexSessionSearch(
  deps: { readonly sessions: ReadonlyMap<string, Session>; readonly texts: SearchTextSource | null },
  query: SessionSearchQuery,
  limit: number,
  RECALL: RecallPolicy,
): SessionSearchHit[] {
  const { sessions, texts } = deps;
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

  const hits: SessionSearchHit[] = [];
  for (const session of candidates) {
    const rows =
      texts === null
        ? [{ seq: 0, role: 'session', content: `${metaLine(session)} ${session.adapterId}` }]
        : storedRows(texts, session);
    const { score, snippets } = matchLines(rows, regex, terms, RECALL.maxSnippetsPerHit);
    if (score === 0) continue;
    if (query.minScore !== undefined && score < query.minScore) continue;
    hits.push(toHit(session, score, snippets));
  }
  return hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt).slice(0, limit);
}

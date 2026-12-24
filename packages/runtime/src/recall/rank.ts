/**
 * Recall keyword/regex/native search and hit ranking.
 */
import type {
  RecallSource,
  Session,
  SessionSearchHit,
  SessionSearchQuery,
  SessionSnippet,
} from '@dirijen/protocol';
import type { RecallRuntimeDeps } from '../recall-runtime.ts';
import { redactSecrets } from '../redact.ts';
import type { CompiledTranscript } from '../views/ir.ts';
import { compileSafePattern, findMatches } from '../views/lower.ts';
import { pointerForNode } from '../views/pointers.ts';
import { inScope, normalizeCwd } from './config.ts';
import { pointerForSnippet } from './pointers.ts';
import { queryTerms, snippetExcerpt } from './query.ts';

export interface RecallSearchDeps {
  readonly deps: RecallRuntimeDeps;
  readonly compileFor: (
    session: Session,
    opts?: { source?: RecallSource; redact?: boolean },
  ) => Promise<CompiledTranscript>;
}

export function createRecallSearch(
  ctx: RecallSearchDeps,
): (query: SessionSearchQuery) => Promise<SessionSearchHit[]> {
  const { deps, compileFor } = ctx;

  const enrichKeywordHit = async (hit: SessionSearchHit): Promise<SessionSearchHit> => {
    const redactedSnippets = hit.snippets.map((snippet) => ({
      ...snippet,
      excerpt: redactSecrets(snippet.excerpt).text,
    }));
    const session = deps.getSession(hit.sessionId);
    if (session === undefined) return { ...hit, snippets: redactedSnippets };
    try {
      const compiled = await compileFor(session);
      const snippets: SessionSnippet[] = redactedSnippets.map((snippet) => {
        const located = pointerForSnippet(compiled, snippet.seq, snippet.excerpt);
        return { ...snippet, ...located };
      });
      return { ...hit, snippets };
    } catch {
      return { ...hit, snippets: redactedSnippets };
    }
  };

  const keywordSearch = async (query: SessionSearchQuery): Promise<SessionSearchHit[]> => {
    const raw = deps.searchStore(query);
    const hits = raw.filter((hit) => {
      if (query.excludeSessionId !== undefined && hit.sessionId === query.excludeSessionId) return false;
      if (query.scope !== undefined && query.cwd !== undefined) {
        const session = deps.getSession(hit.sessionId);
        if (session !== undefined && !inScope(session.cwd, query.cwd, query.scope)) return false;
      }
      return true;
    });
    const minScore = query.minScore;
    const filtered = minScore === undefined ? hits : hits.filter((hit) => hit.score >= minScore);
    const enriched: SessionSearchHit[] = [];
    for (const hit of filtered.slice(0, 20)) {
      const item = await enrichKeywordHit(hit);
      if (minScore !== undefined && item.score < minScore) continue;
      enriched.push(item);
    }
    const tail = filtered.slice(20).map((hit) => ({
      ...hit,
      snippets: hit.snippets.map((snippet) => ({
        ...snippet,
        excerpt: redactSecrets(snippet.excerpt).text,
      })),
    }));
    return [...enriched, ...tail];
  };

  const regexSearch = async (query: SessionSearchQuery): Promise<SessionSearchHit[]> => {
    const patternText = query.pattern ?? query.q;
    const regex = compileSafePattern(patternText);
    const limit = Math.min(50, Math.max(1, Math.floor(query.limit ?? 10)));
    const terms = queryTerms(patternText.replace(/[\\^$.*+?()[\]{}|]/g, ' '));
    const candidates = deps
      .listSessions()
      .filter((session) => {
        if (query.adapterId !== undefined && session.adapterId !== query.adapterId) return false;
        if (query.excludeSessionId !== undefined && session.id === query.excludeSessionId) return false;
        if (query.cwd !== undefined) {
          if (query.scope !== undefined) return inScope(session.cwd, query.cwd, query.scope);
          return normalizeCwd(session.cwd) === normalizeCwd(query.cwd);
        }
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 200);
    const hits: SessionSearchHit[] = [];
    let scanned = 0;
    for (const session of candidates) {
      scanned += 1;
      if (scanned > 120 && hits.length >= limit) break;
      try {
        const compiled = await compileFor(session);
        const matches = findMatches(compiled, regex);
        if (matches.length === 0) continue;
        const score = matches.reduce((total, match) => total + match.lines.length, 0);
        if (query.minScore !== undefined && score < query.minScore) continue;
        const snippets: SessionSnippet[] = [];
        for (const match of matches.slice(0, 3)) {
          const pointer = pointerForNode(compiled, match.node);
          for (const line of match.lines.slice(0, 2)) {
            if (snippets.length >= 3) break;
            snippets.push({
              seq: match.node.seq ?? 0,
              role: match.node.role ?? match.node.type,
              excerpt: redactSecrets(snippetExcerpt(line.text, terms)).text,
              ...(pointer !== undefined ? { pointer } : {}),
              blockType: match.node.type,
              line: line.line,
            });
          }
        }
        hits.push({
          sessionId: session.id,
          adapterId: session.adapterId,
          title: session.title ?? null,
          cwd: session.cwd,
          updatedAt: session.updatedAt,
          nativeId: session.nativeId,
          score,
          snippets,
        });
      } catch {
        // A corrupt/unavailable transcript never fails the whole grep.
      }
    }
    return hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt).slice(0, limit);
  };

  const search = async (query: SessionSearchQuery): Promise<SessionSearchHit[]> => {
    if (query.mode === 'regex' || (query.mode === undefined && query.pattern !== undefined)) {
      return regexSearch(query);
    }
    const hits = await keywordSearch(query);
    const wanted = query.q.trim();
    if (wanted === '' || hits.length >= (query.limit ?? 10)) return hits;
    // On-demand search over imported/native-only transcripts absent from the log index.
    const existing = new Set(hits.map((hit) => hit.sessionId));
    const terms = queryTerms(wanted);
    if (terms.length === 0) return hits;
    const nativeCandidates = deps
      .listSessions()
      .filter((session) => {
        if (existing.has(session.id)) return false;
        if (session.nativeId === null) return false;
        if (!session.adopted && deps.projectedMessages(session.id).length > 0) return false;
        if (query.adapterId !== undefined && session.adapterId !== query.adapterId) return false;
        if (query.excludeSessionId !== undefined && session.id === query.excludeSessionId) return false;
        if (query.cwd !== undefined) {
          if (query.scope !== undefined) return inScope(session.cwd, query.cwd, query.scope);
          return normalizeCwd(session.cwd) === normalizeCwd(query.cwd);
        }
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 25);
    for (const session of nativeCandidates) {
      try {
        const compiled = await compileFor(session, { source: `native:${session.adapterId}` });
        const termsLower = terms;
        const matches: Array<{ node: (typeof compiled.nodes)[number]; line: string; lineNumber: number }> =
          [];
        for (const node of compiled.nodes) {
          if (!node.searchable || node.startLine === undefined) continue;
          const startLine = node.startLine;
          node.content.forEach((line, index) => {
            const lower = line.toLowerCase();
            if (termsLower.some((term) => lower.includes(term))) {
              matches.push({ node, line, lineNumber: startLine + 1 + index });
            }
          });
          if (matches.length >= 30) break;
        }
        if (matches.length === 0) continue;
        const score = Math.min(matches.length, 20) / 2;
        if (query.minScore !== undefined && score < query.minScore) continue;
        const snippets: SessionSnippet[] = [];
        for (const match of matches.slice(0, 3)) {
          const pointer = pointerForNode(compiled, match.node);
          snippets.push({
            seq: match.node.seq ?? 0,
            role: match.node.role ?? match.node.type,
            excerpt: redactSecrets(snippetExcerpt(match.line, termsLower)).text,
            ...(pointer !== undefined ? { pointer } : {}),
            blockType: match.node.type,
            line: match.lineNumber,
          });
        }
        hits.push({
          sessionId: session.id,
          adapterId: session.adapterId,
          title: session.title ?? null,
          cwd: session.cwd,
          updatedAt: session.updatedAt,
          nativeId: session.nativeId,
          score,
          snippets,
        });
      } catch {
        // Ignore transcript read failures and continue.
      }
    }
    return hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
  };

  return search;
}

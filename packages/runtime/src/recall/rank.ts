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
import { DEFAULT_REDACTOR, type Redactor } from '../redact.ts';
import { matchesSessionSearchQuery } from '../session-filter.ts';
import { excerptAround, queryTerms } from '../text.ts';
import type { CompiledTranscript } from '../views/ir.ts';
import { compileSafePattern, findMatches } from '../views/lower.ts';
import { pointerForNode } from '../views/pointers.ts';
import { type RecallPolicy, resolveRecallPolicy } from './config.ts';
import { pointerForSnippet } from './pointers.ts';

export interface RecallSearchDeps {
  readonly deps: RecallRuntimeDeps;
  readonly compileFor: (
    session: Session,
    opts?: { source?: RecallSource; redact?: boolean },
  ) => Promise<CompiledTranscript>;
  /** Resolved policy defaults; direct callers inherit {@link DEFAULT_RECALL_POLICY}. */
  readonly policy?: Partial<RecallPolicy>;
}

export interface RecallSearchRuntime {
  readonly deps: RecallRuntimeDeps;
  readonly compileFor: RecallSearchDeps['compileFor'];
  readonly redactor: Redactor;
  readonly policy: RecallPolicy;
  readonly withNow: (query: SessionSearchQuery) => SessionSearchQuery;
}

async function enrichKeywordHit(
  runtime: RecallSearchRuntime,
  hit: SessionSearchHit,
): Promise<SessionSearchHit> {
  const redactedSnippets = hit.snippets.map((snippet) => ({
    ...snippet,
    excerpt: runtime.redactor.redact(snippet.excerpt).text,
  }));
  const session = runtime.deps.getSession(hit.sessionId);
  if (session === undefined) return { ...hit, snippets: redactedSnippets };
  try {
    const compiled = await runtime.compileFor(session);
    const snippets: SessionSnippet[] = redactedSnippets.map((snippet) => {
      const located = pointerForSnippet(compiled, snippet.seq, snippet.excerpt);
      return { ...snippet, ...located };
    });
    return { ...hit, snippets };
  } catch {
    return { ...hit, snippets: redactedSnippets };
  }
}

async function keywordSearch(
  runtime: RecallSearchRuntime,
  query: SessionSearchQuery,
): Promise<SessionSearchHit[]> {
  const raw = runtime.deps.searchStore(runtime.withNow(query));
  const hits = raw.filter((hit) => {
    if (query.excludeSessionId !== undefined && hit.sessionId === query.excludeSessionId) return false;
    if (query.scope === undefined || query.cwd === undefined) return true;
    const session = runtime.deps.getSession(hit.sessionId);
    if (session === undefined) return true;
    return matchesSessionSearchQuery(session, query, { useScope: true, normalizeCwd: true });
  });
  const minScore = query.minScore;
  const filtered = minScore === undefined ? hits : hits.filter((hit) => hit.score >= minScore);
  const enriched: SessionSearchHit[] = [];
  for (const hit of filtered.slice(0, runtime.policy.keywordFetchLimit)) {
    const item = await enrichKeywordHit(runtime, hit);
    if (minScore !== undefined && item.score < minScore) continue;
    enriched.push(item);
  }
  const tail = filtered.slice(runtime.policy.keywordFetchLimit).map((hit) => ({
    ...hit,
    snippets: hit.snippets.map((snippet) => ({
      ...snippet,
      excerpt: runtime.redactor.redact(snippet.excerpt).text,
    })),
  }));
  return [...enriched, ...tail];
}

async function regexSearch(
  runtime: RecallSearchRuntime,
  query: SessionSearchQuery,
): Promise<SessionSearchHit[]> {
  const patternText = query.pattern ?? query.q;
  const regex = compileSafePattern(patternText);
  const limit = Math.min(
    runtime.policy.keywordMaxLimit,
    Math.max(1, Math.floor(query.limit ?? runtime.policy.keywordDefaultLimit)),
  );
  const terms = queryTerms(patternText.replace(/[\\^$.*+?()[\]{}|]/g, ' '));
  const candidates = runtime.deps
    .listSessions()
    .filter((session) =>
      matchesSessionSearchQuery(session, query, {
        useScope: query.scope !== undefined,
        normalizeCwd: true,
      }),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, runtime.policy.regexCandidateLimit);
  const hits: SessionSearchHit[] = [];
  let scanned = 0;
  for (const session of candidates) {
    scanned += 1;
    if (scanned > runtime.policy.regexScanStop && hits.length >= limit) break;
    try {
      const compiled = await runtime.compileFor(session);
      const matches = findMatches(compiled, regex);
      if (matches.length === 0) continue;
      const score = matches.reduce((total, match) => total + match.lines.length, 0);
      if (query.minScore !== undefined && score < query.minScore) continue;
      const snippets: SessionSnippet[] = [];
      for (const match of matches.slice(0, runtime.policy.maxSnippetsPerHit)) {
        const pointer = pointerForNode(compiled, match.node);
        for (const line of match.lines.slice(0, 2)) {
          if (snippets.length >= runtime.policy.maxSnippetsPerHit) break;
          snippets.push({
            seq: match.node.seq ?? 0,
            role: match.node.role ?? match.node.type,
            excerpt: runtime.redactor.redact(excerptAround(line.text, terms)).text,
            ...(pointer !== undefined ? { pointer } : {}),
            blockType: match.node.type,
            line: line.line,
            ...(pointer !== undefined
              ? { blockRange: { startLine: pointer.startLine, endLine: pointer.endLine } }
              : {}),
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
}

async function searchRecall(
  runtime: RecallSearchRuntime,
  query: SessionSearchQuery,
): Promise<SessionSearchHit[]> {
  const timed = runtime.withNow(query);
  if (timed.mode === 'regex' || (timed.mode === undefined && timed.pattern !== undefined)) {
    return regexSearch(runtime, timed);
  }
  const hits = await keywordSearch(runtime, timed);
  const wanted = timed.q.trim();
  if (wanted === '' || hits.length >= (timed.limit ?? runtime.policy.keywordDefaultLimit)) return hits;
  // On-demand search over imported/native-only transcripts absent from the log index.
  const existing = new Set(hits.map((hit) => hit.sessionId));
  const terms = queryTerms(wanted);
  if (terms.length === 0) return hits;
  const nativeCandidates = runtime.deps
    .listSessions()
    .filter((session) => {
      if (existing.has(session.id)) return false;
      if (session.nativeId === null) return false;
      if (!session.adopted && runtime.deps.projectedMessages(session.id).length > 0) return false;
      return matchesSessionSearchQuery(session, timed, {
        useScope: timed.scope !== undefined,
        normalizeCwd: true,
      });
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, runtime.policy.nativeSearchCandidateLimit);
  for (const session of nativeCandidates) {
    try {
      const compiled = await runtime.compileFor(session, { source: `native:${session.adapterId}` });
      const termsLower = terms;
      const matches: Array<{ node: (typeof compiled.nodes)[number]; line: string; lineNumber: number }> = [];
      for (const node of compiled.nodes) {
        if (!node.searchable || node.startLine === undefined) continue;
        const startLine = node.startLine;
        node.content.forEach((line, index) => {
          const lower = line.toLowerCase();
          if (termsLower.some((term) => lower.includes(term))) {
            matches.push({ node, line, lineNumber: startLine + 1 + index });
          }
        });
        if (matches.length >= runtime.policy.regexMaxMatches) break;
      }
      if (matches.length === 0) continue;
      const score = Math.min(matches.length, runtime.policy.regexMaxNativeMatches) / 2;
      if (timed.minScore !== undefined && score < timed.minScore) continue;
      const snippets: SessionSnippet[] = [];
      for (const match of matches.slice(0, runtime.policy.maxSnippetsPerHit)) {
        const pointer = pointerForNode(compiled, match.node);
        snippets.push({
          seq: match.node.seq ?? 0,
          role: match.node.role ?? match.node.type,
          excerpt: runtime.redactor.redact(excerptAround(match.line, termsLower)).text,
          ...(pointer !== undefined ? { pointer } : {}),
          blockType: match.node.type,
          line: match.lineNumber,
          ...(pointer !== undefined
            ? { blockRange: { startLine: pointer.startLine, endLine: pointer.endLine } }
            : {}),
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
}

export function createRecallSearch(
  ctx: RecallSearchDeps,
): (query: SessionSearchQuery) => Promise<SessionSearchHit[]> {
  const { deps, compileFor } = ctx;
  const policy = resolveRecallPolicy({ ...(ctx.policy ?? {}), now: ctx.policy?.now ?? deps.now });
  const runtime: RecallSearchRuntime = {
    deps,
    compileFor,
    redactor: deps.redactor ?? DEFAULT_REDACTOR,
    policy,
    withNow: (query) =>
      query.now !== undefined
        ? query
        : { ...query, now: policy.now !== undefined ? policy.now() : deps.now() },
  };
  return (query) => searchRecall(runtime, query);
}

/**
 * Recall 2.0 runtime: view/pointer orchestration, keyword/regex search,
 * on-demand prompt recall for explicit session mentions, previews, and fail-open injection.
 */
import type {
  Message,
  PointerResolution,
  PromptContextReference,
  PromptRecallOption,
  RecallAppliedEvent,
  RecallConfig,
  RecallPreview,
  RecallProvider,
  RecallRanker,
  RecallScope,
  RecallSkippedEvent,
  RecallSource,
  Session,
  SessionSearchHit,
  SessionSearchQuery,
  SessionSnippet,
  SessionView,
  SessionViewOptions,
  ViewPointer,
} from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { createDirijenBlockPrompt, createDirijenCustomBlock } from './prompt-block.ts';
import { redactSecrets } from './redact.ts';
import { buildSessionView, compileTranscript, resolveCompiledPointer } from './views/compiler.ts';
import type { CompiledTranscript } from './views/ir.ts';
import { compileSafePattern, findMatches } from './views/lower.ts';
import { pointerForNode } from './views/pointers.ts';

export interface RecallRuntimeDeps {
  listSessions(): Session[];
  getSession(id: string): Session | undefined;
  searchStore(query: SessionSearchQuery): SessionSearchHit[];
  projectedMessages(id: string): Message[];
  headSeq(id: string): number;
  loadNative(session: Session): Promise<Message[] | undefined>;
  now(): number;
  providers?: RecallProvider[];
  rankers?: RecallRanker[];
}

export interface PromptRecallOutcome {
  /** Context block prepended to the harness prompt (absent when not injected). */
  context?: string;
  /** Event to publish once the turn id exists (type without session/turn). */
  event?: Omit<RecallAppliedEvent, 'sessionId' | 'turnId'> | Omit<RecallSkippedEvent, 'sessionId' | 'turnId'>;
}

import { buildContext, capabilityInstructions } from './recall/context.ts';
import { digestFromView } from './recall/digest.ts';
import { createGather } from './recall/gather.ts';
import {
  DEFAULT_RECALL,
  escapeUntrusted,
  inScope,
  normalizeCwd,
  pointerForSnippet,
  queryTerms,
  resolveRecallConfig,
  snippetExcerpt,
} from './recall/helpers.ts';
import type { GatherResult } from './recall/types.ts';

export { digestFromView };

export function createRecallRuntime(deps: RecallRuntimeDeps, defaultConfig?: RecallConfig) {
  const nativeCache = new Map<string, { stamp: string; messages: Message[] }>();
  const instructionsSent = new Set<string>();

  const loadTranscript = async (
    session: Session,
    opts: { source?: RecallSource } = {},
  ): Promise<{ messages: Message[]; source: RecallSource; headSeq: number }> => {
    const headSeq = deps.headSeq(session.id);
    const projected = deps.projectedMessages(session.id);
    const wantsNative =
      opts.source !== undefined
        ? opts.source !== 'dirijen-log'
        : session.nativeId !== null && (session.adopted === true || projected.length === 0);
    if (wantsNative && session.nativeId !== null) {
      const stamp = `${session.id}|${session.nativeId}|${headSeq}`;
      const cached = nativeCache.get(session.id);
      let native: Message[] | undefined;
      if (cached !== undefined && cached.stamp === stamp) native = cached.messages;
      else {
        const loaded = await deps.loadNative(session);
        if (loaded !== undefined && loaded.length > 0) {
          native = loaded;
          nativeCache.set(session.id, { stamp, messages: loaded });
          while (nativeCache.size > 16) {
            const oldest = nativeCache.keys().next().value;
            if (oldest === undefined) break;
            nativeCache.delete(oldest);
          }
        }
      }
      if (native !== undefined && (projected.length === 0 || session.adopted === true)) {
        return { messages: native, source: `native:${session.adapterId}`, headSeq };
      }
    }
    if (projected.length === 0 && session.nativeId !== null) {
      const native = await deps.loadNative(session);
      if (native !== undefined && native.length > 0) {
        return { messages: native, source: `native:${session.adapterId}`, headSeq };
      }
    }
    return { messages: projected, source: 'dirijen-log', headSeq };
  };

  const compileFor = async (
    session: Session,
    opts: { source?: RecallSource; redact?: boolean } = {},
  ): Promise<CompiledTranscript> => {
    const loaded = await loadTranscript(session, opts);
    return compileTranscript({
      sessionId: session.id,
      messages: loaded.messages,
      projectionHeadSeq: loaded.headSeq,
      source: loaded.source,
      redact: opts.redact ?? true,
    });
  };

  const viewFor = async (session: Session, opts: SessionViewOptions = {}): Promise<SessionView> => {
    const compiled = await compileFor(session, {
      ...(opts.redact !== undefined ? { redact: opts.redact } : {}),
    });
    return buildSessionView(compiled, opts);
  };

  const resolvePointer = async (
    pointer: ViewPointer,
    opts: { maxTokens?: number; contextLines?: number } = {},
  ): Promise<PointerResolution> => {
    const session = deps.getSession(pointer.sessionId);
    if (session === undefined) {
      throw new DirijenError('SESSION_NOT_FOUND', `session '${pointer.sessionId}' was not found`);
    }
    const compiled = await compileFor(session, {
      ...(pointer.source !== undefined ? { source: pointer.source } : {}),
    });
    return resolveCompiledPointer(compiled, pointer, opts);
  };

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
    const enriched: SessionSearchHit[] = [];
    for (const hit of hits.slice(0, 20)) {
      const item = await enrichKeywordHit(hit);
      if (query.minScore !== undefined && item.score < query.minScore) continue;
      enriched.push(item);
    }
    const tail = hits.slice(20).map((hit) => ({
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
          score: Math.min(matches.length, 20) / 2,
          snippets,
        });
      } catch {
        // Ignore transcript read failures and continue.
      }
    }
    return hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
  };

  const detectCompaction = async (session: Session): Promise<boolean> => {
    let messages: Message[];
    try {
      messages = (await loadTranscript(session)).messages;
    } catch {
      messages = deps.projectedMessages(session.id);
    }
    for (const message of messages) {
      for (const block of message.blocks) {
        if (block.type === 'compaction' && (block.status === 'completed' || block.status === 'started')) {
          return true;
        }
        if (block.type === 'text' && /^\[compact summary\b/.test(block.text.trim())) return true;
      }
    }
    return false;
  };

  const gather = createGather({ deps, viewFor, compileFor, detectCompaction, search });
  const preview = async (
    session: Session,
    opts: SessionViewOptions & { maxSessions?: number; maxTokens?: number; scope?: RecallScope } = {},
  ): Promise<RecallPreview> => {
    const query = (opts.query ?? opts.grep ?? '').trim();
    if (query === '') return { query: '', candidates: [], totalTokens: 0 };
    const gathered = await gather({
      session,
      query,
      config: defaultConfig ?? {},
      ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
      ...(opts.maxSessions !== undefined ? { maxSessions: opts.maxSessions } : {}),
      ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    });
    const candidates = gathered.references.map((item) => ({
      ...item.candidate,
      snippets: item.candidate.snippets.map((snippet) => ({
        ...snippet,
        excerpt: redactSecrets(snippet.excerpt).text,
      })),
    }));
    const fromCandidates = candidates.reduce((sum, candidate) => sum + (candidate.view?.tokens ?? 0), 0);
    return {
      query,
      candidates,
      totalTokens: fromCandidates || gathered.totalTokens,
      scope: gathered.scope,
    };
  };

  const buildExplicitFallbackContext = (
    refs: readonly PromptContextReference[],
    alreadyIncludedIds: ReadonlySet<string>,
  ): string | undefined => {
    const block = createDirijenBlockPrompt('recalled_sessions', {
      note: 'Explicitly referenced session metadata. Follow up with recall_view or dirijen read SESSION_ID --view brief to inspect its transcript.',
    });
    for (const ref of refs) {
      if (alreadyIncludedIds.has(ref.sessionId)) continue;
      const target = deps.getSession(ref.sessionId);
      const adapterId = target?.adapterId ?? ref.adapterId ?? 'unknown';
      const cwd = target?.cwd;
      const title = target?.title ?? ref.title ?? '(untitled)';
      const nativeId = target?.nativeId ?? null;
      const date = target !== undefined ? new Date(target.updatedAt).toISOString().slice(0, 10) : undefined;
      const meta = [
        `session ${ref.sessionId}`,
        escapeUntrusted(adapterId),
        ...(date !== undefined ? [date] : []),
        ...(cwd !== undefined ? [`cwd ${escapeUntrusted(cwd)}`] : []),
        ...(nativeId !== null ? [`native ${escapeUntrusted(nativeId)}`] : []),
      ].join(' | ');
      const sessionAttrs: Record<string, string> = {
        id: ref.sessionId,
        adapter: adapterId,
      };
      if (date !== undefined) sessionAttrs['date'] = date;
      if (cwd !== undefined) sessionAttrs['cwd'] = cwd;
      if (nativeId !== null) sessionAttrs['native'] = nativeId;
      createDirijenCustomBlock(block, 'session', {
        attributes: sessionAttrs,
        body: [
          `[${meta}]`,
          `  title: ${escapeUntrusted(title)}`,
          '  REFERENCED SESSION: the user explicitly referenced this session in the prompt via @session mention, but no transcript digest was attached automatically.',
          `  Use recall_view({sessionId: "${escapeUntrusted(ref.sessionId)}", view: "brief"}) or run \`dirijen read ${escapeUntrusted(ref.sessionId)} --view brief\` to inspect it.`,
        ].join('\n'),
      });
    }
    if (block.children.length === 0) return undefined;
    return block.render();
  };

  const recallForPrompt = async (input: {
    session: Session;
    text: string;
    opts: PromptRecallOption | undefined;
    explicitContext?: readonly PromptContextReference[];
  }): Promise<PromptRecallOutcome> => {
    const explicitRefs = input.explicitContext ?? [];
    // Recall is on demand: only explicit session mentions/drags inject context.
    if (explicitRefs.length === 0) return {};
    const startedAt = deps.now();
    const config = resolveRecallConfig(defaultConfig, input.opts);
    const text = input.text.trim();
    const hasExplicitTimeoutOverride = input.opts?.timeoutMs !== undefined;
    const baseTimeoutMs = Math.max(10, Math.floor(config.timeoutMs ?? DEFAULT_RECALL.timeoutMs));
    const timeoutMs = hasExplicitTimeoutOverride ? baseTimeoutMs : Math.max(baseTimeoutMs, 10_000);
    const gatherQuery = text === '' ? '' : text;

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const timeout = new Promise<'timeout'>((resolve) => {
      if (timeoutSignal.aborted) resolve('timeout');
      else timeoutSignal.addEventListener('abort', () => resolve('timeout'), { once: true });
    });
    try {
      const result = await Promise.race([
        gather({
          session: input.session,
          query: gatherQuery,
          config,
          explicit: explicitRefs,
          includeRecovery: false,
          autoSearch: false,
        }),
        timeout,
      ]);
      if (result === 'timeout') {
        const fallback = buildExplicitFallbackContext(explicitRefs, new Set());
        let context: string | undefined;
        if (fallback !== undefined) {
          const withInstructions = instructionsSent.has(input.session.id)
            ? fallback
            : `${capabilityInstructions(config.scope ?? 'cwd')}\n\n${fallback}`;
          instructionsSent.add(input.session.id);
          context = redactSecrets(withInstructions).text;
        }
        return {
          ...(context !== undefined ? { context } : {}),
          event: {
            type: 'recall.skipped',
            reason: 'timeout',
            latencyMs: deps.now() - startedAt,
          },
        };
      }
      const references = result.references;
      const includedIds = new Set(references.map((item) => item.reference.sessionId));
      const fallback = buildExplicitFallbackContext(explicitRefs, includedIds);
      if (references.length === 0) {
        if (fallback === undefined) return {};
        const withInstructions = instructionsSent.has(input.session.id)
          ? fallback
          : `${capabilityInstructions(result.scope)}\n\n${fallback}`;
        instructionsSent.add(input.session.id);
        return { context: redactSecrets(withInstructions).text };
      }
      const filtered: GatherResult = {
        ...result,
        references,
        totalTokens: references.reduce((sum, item) => sum + item.reference.tokens, 0),
      };
      const baseContext =
        fallback !== undefined ? `${buildContext(filtered)}\n\n${fallback}` : buildContext(filtered);
      const context = instructionsSent.has(input.session.id)
        ? baseContext
        : `${capabilityInstructions(filtered.scope)}\n\n${baseContext}`;
      instructionsSent.add(input.session.id);
      const redactedContext = redactSecrets(context);
      return {
        context: redactedContext.text,
        event: {
          type: 'recall.applied',
          query: filtered.query,
          scope: filtered.scope,
          references: filtered.references.map((item) => item.reference),
          latencyMs: deps.now() - startedAt,
          redactionCount: filtered.redactionCount + redactedContext.count,
          injected: true,
        },
      };
    } catch (error) {
      void error;
      const fallback = buildExplicitFallbackContext(explicitRefs, new Set());
      if (fallback !== undefined) {
        const withInstructions = instructionsSent.has(input.session.id)
          ? fallback
          : `${capabilityInstructions(config.scope ?? 'cwd')}\n\n${fallback}`;
        instructionsSent.add(input.session.id);
        return {
          context: redactSecrets(withInstructions).text,
          event: {
            type: 'recall.skipped',
            reason: 'error',
            latencyMs: deps.now() - startedAt,
          },
        };
      }
      return {
        event: {
          type: 'recall.skipped',
          reason: 'error',
          latencyMs: deps.now() - startedAt,
        },
      };
    } finally {
      // AbortSignal.timeout is unref'd and needs no explicit cancellation.
    }
  };

  return {
    search,
    viewFor,
    resolvePointer,
    preview,
    recallForPrompt,
    resetSessionInjection(sessionId: string): void {
      instructionsSent.delete(sessionId);
      nativeCache.delete(sessionId);
    },
    clearInjection(): void {
      instructionsSent.clear();
      nativeCache.clear();
    },
  };
}

export type RecallRuntime = ReturnType<typeof createRecallRuntime>;

export { pointerRef } from './views/lower.ts';

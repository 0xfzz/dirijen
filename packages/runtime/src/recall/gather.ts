/**
 * Recall candidate gathering extracted from `recall-runtime.ts`.
 */
import type {
  PromptContextReference,
  RecallConfig,
  RecallPreviewCandidate,
  RecallProviderContext,
  RecallReference,
  RecallScope,
  RecallSource,
  Session,
  SessionSearchHit,
  SessionSearchQuery,
  SessionView,
  SessionViewKind,
  SessionViewOptions,
} from '@dirijen/protocol';
import type { RecallRuntimeDeps } from '../recall-runtime.ts';
import { DEFAULT_REDACTOR } from '../redact.ts';
import { matchesRecallConfig } from '../session-filter.ts';
import { buildSessionView } from '../views/compiler.ts';
import type { CompiledTranscript } from '../views/ir.ts';
import { hashText } from '../views/tokenizer.ts';
import { awaitWithSignal, recallAbortError, throwIfAborted } from './abort.ts';
import { normalizeCwd, type RecallPolicy, resolveRecallPolicy } from './config.ts';
import { escapeUntrusted, hasSubstantiveExplicitQuery, substantiveQueryTerms } from './query.ts';
import type { GatheredReference, GatherResult } from './types.ts';

export interface GatherRuntimeDeps {
  readonly deps: RecallRuntimeDeps;
  readonly viewFor: (
    session: Session,
    opts?: SessionViewOptions,
    signal?: AbortSignal,
  ) => Promise<SessionView>;
  readonly compileFor: (
    session: Session,
    opts?: { source?: RecallSource; redact?: boolean; signal?: AbortSignal },
  ) => Promise<CompiledTranscript>;
  readonly detectCompaction: (session: Session, signal?: AbortSignal) => Promise<boolean>;
  readonly search: (query: SessionSearchQuery) => Promise<SessionSearchHit[]>;
  /** Resolved policy defaults; direct callers inherit {@link DEFAULT_RECALL_POLICY}. */
  readonly policy?: Partial<RecallPolicy>;
}

export function createGather(ctx: GatherRuntimeDeps) {
  const { deps, viewFor, compileFor, detectCompaction, search } = ctx;
  const policy = resolveRecallPolicy(ctx.policy);
  const redactor = deps.redactor ?? DEFAULT_REDACTOR;
  const gather = async (input: {
    session: Session;
    query: string;
    config: RecallConfig;
    explicit?: readonly PromptContextReference[];
    maxSessions?: number;
    maxTokens?: number;
    scope?: RecallScope;
    includeRecovery?: boolean;
    autoSearch?: boolean;
    /** Deterministic clock in epoch ms; defaults to the injected policy/deps clock. */
    now?: number;
    signal?: AbortSignal;
  }): Promise<GatherResult> => {
    const signal = input.signal;
    throwIfAborted(signal);
    const RECALL = policy;
    const scope = input.scope ?? input.config.scope ?? RECALL.defaultScope;
    const maxSessions = Math.min(
      RECALL.maxSessionsCap,
      Math.max(1, Math.floor(input.maxSessions ?? input.config.maxSessions ?? RECALL.defaultMaxSessions)),
    );
    const maxTokens = Math.max(
      RECALL.minMaxTokens,
      Math.floor(input.maxTokens ?? input.config.maxTokens ?? RECALL.defaultMaxTokens),
    );
    const query = input.query.trim();
    const autoTerms = substantiveQueryTerms(query);
    const references: GatheredReference[] = [];
    const used = new Set<string>();
    let totalTokens = 0;
    let redactionCount = 0;
    const remaining = (): number => Math.max(RECALL.minRemainingTokens, maxTokens - totalTokens);

    const redaction = input.config.redact === undefined ? {} : { redact: input.config.redact };
    const withRedaction = (opts: SessionViewOptions): SessionViewOptions => ({ ...opts, ...redaction });
    const addReference = async (
      target: Session,
      viewOpts: SessionViewOptions,
      candidate: RecallPreviewCandidate,
      explicit = false,
    ): Promise<boolean> => {
      if (used.has(target.id)) return false;
      throwIfAborted(signal);
      let view = await awaitWithSignal(viewFor(target, withRedaction(viewOpts), signal), signal);
      throwIfAborted(signal);
      if (view.tokens === 0 && viewOpts.view === 'adaptive') {
        view = await awaitWithSignal(
          viewFor(
            target,
            withRedaction({
              view: 'brief',
              ...(viewOpts.maxTokens !== undefined ? { maxTokens: viewOpts.maxTokens } : {}),
            }),
            signal,
          ),
          signal,
        );
        throwIfAborted(signal);
      }
      if (view.markdown.trim() === '') return false;
      const budget = Math.min(viewOpts.maxTokens ?? remaining(), remaining());
      let markdown = view.markdown;
      if (view.tokens > budget) {
        const compiled = await awaitWithSignal(
          compileFor(target, signal !== undefined ? { ...redaction, signal } : { ...redaction }),
          signal,
        );
        throwIfAborted(signal);
        const capped = buildSessionView(
          compiled,
          withRedaction({
            ...viewOpts,
            view: view.view,
            maxTokens: budget,
          }),
        );
        markdown = capped.markdown;
        view = capped;
      }
      if (markdown.trim() === '') return false;
      const viewRedacted = redactor.redact(markdown);
      redactionCount += (view.redactionCount ?? 0) + viewRedacted.count;
      const safeMarkdown = escapeUntrusted(viewRedacted.text);
      const pointers = view.pointers.slice(0, RECALL.maxPointersPerReference);
      const reference: RecallReference = {
        sessionId: target.id,
        ...(target.title !== undefined ? { title: escapeUntrusted(redactor.redact(target.title).text) } : {}),
        adapterId: target.adapterId,
        updatedAt: target.updatedAt,
        view: view.view,
        pointers,
        tokens: view.tokens,
        digestHash: hashText(markdown),
        truncated: view.truncated,
        source: view.source,
      };
      references.push({
        reference,
        markdown: safeMarkdown,
        session: target,
        candidate: { ...candidate, view },
        ...(explicit ? { explicit: true } : {}),
      });
      used.add(target.id);
      totalTokens += view.tokens;
      return true;
    };

    // Explicit server-resolved references are included first and force-included.
    const explicitRefs = input.explicit ?? [];
    const explicitBudget = Math.max(
      RECALL.minMaxTokens,
      Math.floor((maxTokens * RECALL.explicitBudgetShare) / Math.max(1, explicitRefs.length)),
    );
    for (const ref of explicitRefs) {
      throwIfAborted(signal);
      const target = deps.getSession(ref.sessionId);
      if (target === undefined) continue;
      const effectiveQuery = ref.query ?? (query !== '' ? query : undefined);
      const viewKind: SessionViewKind =
        ref.view ??
        (ref.grep !== undefined || hasSubstantiveExplicitQuery(effectiveQuery, ref.title ?? target.title)
          ? 'adaptive'
          : 'brief');
      const sessionViewOpts: SessionViewOptions = {
        view: viewKind,
        ...(ref.grep !== undefined ? { grep: ref.grep } : {}),
        ...((viewKind === 'adaptive' || viewKind === 'transposed') && effectiveQuery !== undefined
          ? { query: effectiveQuery }
          : {}),
        maxTokens: Math.max(RECALL.minMaxTokens, Math.floor(ref.maxTokens ?? explicitBudget)),
      };
      const candidate: RecallPreviewCandidate = {
        sessionId: target.id,
        ...(target.title !== undefined ? { title: target.title } : {}),
        adapterId: target.adapterId,
        cwd: target.cwd,
        updatedAt: target.updatedAt,
        score: RECALL.explicitScore,
        reason: 'explicit reference',
        snippets: [],
      };
      await addReference(target, sessionViewOpts, candidate, true);
    }

    // Compaction recovery: recover pre-compaction detail from the same session.
    if (
      (input.includeRecovery ?? true) &&
      autoTerms.length > 0 &&
      (await awaitWithSignal(detectCompaction(input.session, signal), signal))
    ) {
      throwIfAborted(signal);
      const target = input.session;
      try {
        const candidate: RecallPreviewCandidate = {
          sessionId: target.id,
          ...(target.title !== undefined ? { title: target.title } : {}),
          adapterId: target.adapterId,
          cwd: target.cwd,
          updatedAt: target.updatedAt,
          score: RECALL.compactionRecoveryScore,
          reason: 'compaction recovery',
          snippets: [],
        };
        await addReference(
          target,
          {
            view: 'adaptive',
            query,
            maxTokens: Math.max(
              RECALL.minMaxTokens,
              Math.floor(Math.min(remaining(), maxTokens * RECALL.compactionRecoveryShare)),
            ),
          },
          candidate,
        );
      } catch (error) {
        if (signal?.aborted) throw recallAbortError(signal);
        // Recovery is best effort; normal recall still proceeds.
        void error;
      }
    }

    if (input.autoSearch === false || references.length >= maxSessions || autoTerms.length === 0) {
      return { query, scope, references, totalTokens, redactionCount };
    }

    const autoQuery = autoTerms.join(' ');
    const now = input.now ?? RECALL.now?.() ?? deps.now();
    const storeQuery: SessionSearchQuery = {
      q: autoQuery,
      limit: RECALL.autoSearchFetchLimit,
      excludeSessionId: input.session.id,
      now,
      ...(scope === 'cwd' ? { cwd: input.session.cwd } : {}),
    };
    let hits = await awaitWithSignal(search(storeQuery), signal);
    throwIfAborted(signal);
    hits = hits.filter((hit) => {
      const session = deps.getSession(hit.sessionId);
      if (session === undefined) return false;
      return matchesRecallConfig(session, input.config, { currentCwd: input.session.cwd, scope });
    });

    const providerContext: RecallProviderContext = {
      sessionId: input.session.id,
      cwd: input.session.cwd,
      scope,
      query,
    };
    const providerRanked: Array<{
      hit: SessionSearchHit;
      session: Session | undefined;
      score: number;
      matchedTerms: number;
      reason?: string;
    }> = [];
    for (const provider of deps.providers ?? []) {
      if (provider.search === undefined) continue;
      throwIfAborted(signal);
      try {
        const candidates = await awaitWithSignal(provider.search(providerContext), signal);
        throwIfAborted(signal);
        for (const candidate of candidates) {
          const target = deps.getSession(candidate.sessionId);
          if (target === undefined) continue;
          if (
            !matchesRecallConfig(target, input.config, {
              currentCwd: input.session.cwd,
              scope,
              skipSessionId: input.session.id,
            })
          ) {
            continue;
          }
          providerRanked.push({
            hit: {
              sessionId: target.id,
              adapterId: target.adapterId,
              title: target.title ?? null,
              cwd: target.cwd,
              updatedAt: target.updatedAt,
              nativeId: target.nativeId,
              score: candidate.score,
              snippets: [],
            },
            session: target,
            score: candidate.score,
            matchedTerms: 1,
            ...(candidate.reason !== undefined ? { reason: candidate.reason } : {}),
          });
        }
      } catch (error) {
        if (signal?.aborted) throw recallAbortError(signal);
        // Provider failures fail open; local recall still runs.
        void error;
      }
    }

    const currentCwd = normalizeCwd(input.session.cwd);
    const ranked: Array<{
      hit: SessionSearchHit;
      session: Session | undefined;
      score: number;
      matchedTerms: number;
      reason?: string;
    }> = hits.map((hit) => {
      const session = deps.getSession(hit.sessionId);
      const matchedTerms = autoTerms.filter((term) =>
        hit.snippets.some((snippet) => snippet.excerpt.toLowerCase().includes(term)),
      ).length;
      const ageDays =
        session !== undefined ? Math.max(0, (now - hit.updatedAt) / RECALL.daysMs) : RECALL.defaultAgeDays;
      const recency = 1 / (1 + ageDays * RECALL.recencyDecayPerDay);
      const scopeBoost =
        session !== undefined && normalizeCwd(session.cwd) === currentCwd
          ? RECALL.scopeBoostSameCwd
          : RECALL.scopeBoostOther;
      const lineage =
        session !== undefined &&
        (session.parentSessionId === input.session.id ||
          input.session.parentSessionId === session.id ||
          (session.forkFrom !== null && input.session.forkFrom === session.forkFrom))
          ? RECALL.lineageBoost
          : 0;
      const base = Math.max(hit.score, matchedTerms * RECALL.termMatchScore);
      const score = base + recency + scopeBoost + lineage;
      return { hit, session, score, matchedTerms };
    });
    const minScore = input.config.minScore ?? RECALL.defaultMinScore;
    let filtered = ranked
      .filter(
        (item) =>
          item.session !== undefined &&
          (item.matchedTerms > 0 || item.reason !== undefined) &&
          item.score >= minScore,
      )
      .sort((a, b) => b.score - a.score || b.hit.updatedAt - a.hit.updatedAt);
    if (providerRanked.length > 0) {
      filtered = [...filtered, ...providerRanked].sort(
        (a, b) => b.score - a.score || b.hit.updatedAt - a.hit.updatedAt,
      );
    }
    for (const ranker of deps.rankers ?? []) {
      if (ranker.rank === undefined) continue;
      throwIfAborted(signal);
      try {
        const ordered = await awaitWithSignal(
          ranker.rank(
            filtered.map((item) => ({
              sessionId: item.hit.sessionId,
              score: item.score,
              ...(item.reason !== undefined ? { reason: item.reason } : {}),
            })),
            providerContext,
          ),
          signal,
        );
        throwIfAborted(signal);
        const position = new Map(ordered.map((candidate, index) => [candidate.sessionId, index]));
        const bonus = new Map(ordered.map((candidate) => [candidate.sessionId, candidate.score]));
        filtered.sort((a, b) => {
          const left = position.get(a.hit.sessionId) ?? Number.POSITIVE_INFINITY;
          const right = position.get(b.hit.sessionId) ?? Number.POSITIVE_INFINITY;
          if (left !== right) return left - right;
          return (bonus.get(b.hit.sessionId) ?? b.score) - (bonus.get(a.hit.sessionId) ?? a.score);
        });
      } catch (error) {
        if (signal?.aborted) throw recallAbortError(signal);
        // Ranker failures fail open; keep prior order.
        void error;
      }
    }

    // Collapse repeated/duplicate sessions (same cwd + normalized title) keeping best.
    const seenKeys = new Set<string>();
    const deduped: typeof filtered = [];
    for (const item of filtered) {
      if (item.session === undefined) continue;
      const title = (item.session.title ?? '').trim().toLowerCase();
      const key = `${normalizeCwd(item.session.cwd)}|${title}`;
      if (title !== '' && seenKeys.has(key)) continue;
      if (title !== '') seenKeys.add(key);
      deduped.push(item);
    }

    const autoSlots = Math.max(0, maxSessions - references.length);
    for (const item of deduped.slice(0, autoSlots)) {
      throwIfAborted(signal);
      const target = item.session;
      if (target === undefined) continue;
      const perSession = Math.max(
        RECALL.minMaxTokens,
        Math.floor(remaining() / Math.max(1, autoSlots - references.length)),
      );
      const candidate: RecallPreviewCandidate = {
        sessionId: target.id,
        ...(target.title !== undefined ? { title: target.title } : {}),
        adapterId: target.adapterId,
        cwd: target.cwd,
        updatedAt: target.updatedAt,
        score: Math.round(item.score * RECALL.scoreRoundingFactor) / RECALL.scoreRoundingFactor,
        reason: item.reason ?? `matched ${item.matchedTerms} term${item.matchedTerms === 1 ? '' : 's'}`,
        snippets: item.hit.snippets,
      };
      try {
        await addReference(target, { view: 'adaptive', query, maxTokens: perSession }, candidate);
      } catch (error) {
        if (signal?.aborted) throw recallAbortError(signal);
        // Skip an unreadable candidate; recall stays fail-open.
        void error;
      }
    }
    throwIfAborted(signal);
    return { query, scope, references, totalTokens, redactionCount };
  };

  return gather;
}

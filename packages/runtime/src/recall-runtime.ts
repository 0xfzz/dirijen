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
  SessionView,
  SessionViewOptions,
  ViewPointer,
} from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import { awaitWithSignal, recallAbortError, throwIfAborted } from './recall/abort.ts';
import { DEFAULT_REDACTOR, type Redactor } from './redact.ts';
import {
  buildSessionView,
  createTranscriptCompiler,
  resolveCompiledPointer,
  type TranscriptCompiler,
} from './views/compiler.ts';
import type { CompiledTranscript } from './views/ir.ts';

export interface RecallRuntimeDeps {
  listSessions(): Session[];
  getSession(id: string): Session | undefined;
  searchStore(query: SessionSearchQuery): SessionSearchHit[];
  /** Whether the search index holds this session's messages, not only its title. */
  hasIndexedText?(sessionId: string): boolean;
  projectedMessages(id: string): Message[];
  headSeq(id: string): number;
  loadNative(session: Session, signal?: AbortSignal): Promise<Message[] | undefined>;
  now(): number;
  /** Instance-owned compiled-view cache; defaults to a fresh compiler per recall runtime. */
  compiler?: TranscriptCompiler;
  /** Injectable secret redactor; defaults to the baseline rules. */
  redactor?: Redactor;
  providers?: RecallProvider[];
  rankers?: RecallRanker[];
  /** Host policy overrides (ranking, budgets, deterministic clock, instructions). */
  recallPolicy?: Partial<RecallPolicy>;
  /** View truncation/cache defaults forwarded by the runtime options. */
  viewLimits?: Partial<ViewLimits>;
  /** Transcript projection limits forwarded by the runtime options. */
  transcriptLimits?: Partial<TranscriptLimits>;
}

export interface PromptRecallOutcome {
  /** Context block prepended to the harness prompt (absent when not injected). */
  context?: string;
  /** Event to publish once the turn id exists (type without session/turn). */
  event?: Omit<RecallAppliedEvent, 'sessionId' | 'turnId'> | Omit<RecallSkippedEvent, 'sessionId' | 'turnId'>;
}

import type { TranscriptLimits, ViewLimits } from './config/limits.ts';
import {
  DEFAULT_RECALL,
  type RecallPolicy,
  resolveRecallConfig,
  resolveRecallPolicy,
} from './recall/config.ts';
import { buildContext, prepareRecallContext } from './recall/context.ts';
import { digestFromView } from './recall/digest.ts';
import { createGather } from './recall/gather.ts';
import { buildExplicitFallbackContext } from './recall/pointers.ts';
import { createRecallSearch } from './recall/rank.ts';
import type { GatherResult } from './recall/types.ts';
import {
  hasCompactionMarker,
  nativeTranscriptStamp,
  rememberNativeTranscript,
  resolveTranscriptSourceDecision,
} from './recall-runtime-state.ts';

export { digestFromView };

export function createRecallRuntime(deps: RecallRuntimeDeps, defaultConfig?: RecallConfig) {
  const nativeCache = new Map<string, { stamp: string; messages: Message[] }>();
  const instructionsSent = new Set<string>();
  const policy = resolveRecallPolicy(deps.recallPolicy);
  const now = policy.now ?? deps.now;
  const viewLimits = deps.viewLimits;
  const compiler =
    deps.compiler ??
    createTranscriptCompiler({
      ...(deps.redactor !== undefined ? { redactor: deps.redactor } : {}),
      ...(viewLimits?.compiledCacheEntries !== undefined
        ? { maxEntries: viewLimits.compiledCacheEntries }
        : {}),
    });
  const redactor = deps.redactor ?? compiler.redactor ?? DEFAULT_REDACTOR;

  const loadTranscript = async (
    session: Session,
    opts: { source?: RecallSource; signal?: AbortSignal; transient?: boolean } = {},
  ): Promise<{ messages: Message[]; source: RecallSource; headSeq: number }> => {
    throwIfAborted(opts.signal);
    const headSeq = deps.headSeq(session.id);
    const projected = deps.projectedMessages(session.id);
    const decision = resolveTranscriptSourceDecision({
      session,
      projectedLength: projected.length,
      ...(opts.source !== undefined ? { requestedSource: opts.source } : {}),
    });
    if (decision !== 'native') return { messages: projected, source: 'dirijen-log', headSeq };
    const stamp = nativeTranscriptStamp(session, headSeq);
    const cached = nativeCache.get(session.id);
    let native: Message[] | undefined;
    if (cached !== undefined && cached.stamp === stamp) native = cached.messages;
    else {
      const loaded = await awaitWithSignal(deps.loadNative(session, opts.signal), opts.signal);
      throwIfAborted(opts.signal);
      if (loaded !== undefined && loaded.length > 0) {
        native = loaded;
        if (opts.transient !== true) rememberNativeTranscript(nativeCache, session.id, stamp, loaded);
      }
    }
    if (
      native !== undefined &&
      (projected.length === 0 || session.adopted === true || opts.source !== undefined)
    ) {
      return { messages: native, source: `native:${session.adapterId}`, headSeq };
    }
    return { messages: projected, source: 'dirijen-log', headSeq };
  };

  const compileFor = async (
    session: Session,
    opts: { source?: RecallSource; redact?: boolean; signal?: AbortSignal; transient?: boolean } = {},
  ): Promise<CompiledTranscript> => {
    const loaded = await loadTranscript(session, opts);
    throwIfAborted(opts.signal);
    return compiler.compile({
      sessionId: session.id,
      messages: loaded.messages,
      projectionHeadSeq: loaded.headSeq,
      source: loaded.source,
      redact: opts.redact ?? true,
      ...(opts.transient === true ? { transient: true } : {}),
      ...(deps.redactor !== undefined ? { redactor: deps.redactor } : {}),
    });
  };

  const viewFor = async (
    session: Session,
    opts: SessionViewOptions = {},
    signal?: AbortSignal,
  ): Promise<SessionView> => {
    const compiled = await compileFor(session, {
      ...(opts.redact !== undefined ? { redact: opts.redact } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });
    throwIfAborted(signal);
    const mergedOpts: SessionViewOptions = {
      ...(viewLimits?.truncateAssistant !== undefined && opts.truncateAssistant === undefined
        ? { truncateAssistant: viewLimits.truncateAssistant }
        : {}),
      ...(viewLimits?.truncateUser !== undefined && opts.truncateUser === undefined
        ? { truncateUser: viewLimits.truncateUser }
        : {}),
      ...opts,
    };
    return buildSessionView(compiled, mergedOpts, {
      ...(viewLimits?.maxPatternLength !== undefined
        ? { maxPatternLength: viewLimits.maxPatternLength }
        : {}),
    });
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

  const search = createRecallSearch({ deps, compileFor, policy });

  const detectCompaction = async (session: Session, signal?: AbortSignal): Promise<boolean> => {
    throwIfAborted(signal);
    let messages: Message[];
    try {
      messages = (await loadTranscript(session, signal !== undefined ? { signal } : {})).messages;
      throwIfAborted(signal);
    } catch (error) {
      if (signal?.aborted) throw recallAbortError(signal);
      void error;
      messages = deps.projectedMessages(session.id);
    }
    return hasCompactionMarker(messages);
  };

  const gather = createGather({ deps, viewFor, compileFor, detectCompaction, search, policy });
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
      now: now(),
      ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
      ...(opts.maxSessions !== undefined ? { maxSessions: opts.maxSessions } : {}),
      ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    });
    const candidates = gathered.references.map((item) => ({
      ...item.candidate,
      snippets: item.candidate.snippets.map((snippet) => ({
        ...snippet,
        excerpt: redactor.redact(snippet.excerpt).text,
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

  const recallForPrompt = async (input: {
    session: Session;
    text: string;
    opts: PromptRecallOption | undefined;
    explicitContext?: readonly PromptContextReference[];
    signal?: AbortSignal;
  }): Promise<PromptRecallOutcome> => {
    const explicitRefs = input.explicitContext ?? [];
    // Recall is on demand: only explicit session mentions/drags inject context.
    if (explicitRefs.length === 0) return {};
    const startedAt = now();
    const config = resolveRecallConfig(defaultConfig, input.opts);
    const text = input.text.trim();
    const hasExplicitTimeoutOverride = input.opts?.timeoutMs !== undefined;
    const baseTimeoutMs = Math.max(
      policy.minTimeoutMs,
      Math.floor(config.timeoutMs ?? DEFAULT_RECALL.timeoutMs),
    );
    const timeoutMs = hasExplicitTimeoutOverride
      ? baseTimeoutMs
      : Math.max(baseTimeoutMs, policy.implicitTimeoutFloorMs);
    const gatherQuery = text === '' ? '' : text;

    type RecallAttempt = { kind: 'ok'; result: GatherResult } | { kind: 'timeout' } | { kind: 'error' };
    const controller = new AbortController();
    const callerSignal = input.signal;
    const onCallerAbort = (): void => controller.abort(callerSignal?.reason);
    if (callerSignal !== undefined) {
      if (callerSignal.aborted) controller.abort(callerSignal.reason);
      else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    let attempt: RecallAttempt;
    try {
      attempt = await Effect.runPromise(
        Effect.suspend(() =>
          controller.signal.aborted
            ? Effect.fail(recallAbortError(controller.signal))
            : Effect.tryPromise({
                try: () =>
                  gather({
                    session: input.session,
                    query: gatherQuery,
                    config,
                    explicit: explicitRefs,
                    includeRecovery: false,
                    autoSearch: false,
                    now: now(),
                    signal: controller.signal,
                  }),
                catch: (error) => error,
              }),
        ).pipe(
          Effect.map((result): RecallAttempt => ({ kind: 'ok', result })),
          Effect.catchCause((cause) => {
            if (controller.signal.aborted) return Effect.succeed({ kind: 'error' } as const);
            if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
            return Effect.succeed({ kind: 'error' } as const);
          }),
          Effect.timeoutOrElse({
            duration: Duration.millis(timeoutMs),
            orElse: () =>
              Effect.sync(() => {
                controller.abort(new Error('recall timeout'));
                return { kind: 'timeout' } as const;
              }),
          }),
        ),
      );
    } finally {
      if (callerSignal !== undefined) callerSignal.removeEventListener('abort', onCallerAbort);
    }
    if (attempt.kind === 'timeout' || attempt.kind === 'error') {
      const reason = attempt.kind;
      const fallback = buildExplicitFallbackContext(
        deps.getSession,
        explicitRefs,
        new Set(),
        policy.instructions,
      );
      let context: string | undefined;
      if (fallback !== undefined) {
        context = prepareRecallContext({
          sessionId: input.session.id,
          scope: config.scope ?? policy.defaultScope,
          body: fallback,
          sent: instructionsSent,
          redactor,
          ...(policy.instructions !== undefined ? { instructions: policy.instructions } : {}),
        }).context;
      }
      return {
        ...(context !== undefined ? { context } : {}),
        event: {
          type: 'recall.skipped',
          reason,
          latencyMs: now() - startedAt,
        },
      };
    }
    const result = attempt.result;
    const references = result.references;
    const includedIds = new Set(references.map((item) => item.reference.sessionId));
    const fallback = buildExplicitFallbackContext(
      deps.getSession,
      explicitRefs,
      includedIds,
      policy.instructions,
    );
    if (references.length === 0) {
      if (fallback === undefined) return {};
      const prepared = prepareRecallContext({
        sessionId: input.session.id,
        scope: result.scope,
        body: fallback,
        sent: instructionsSent,
        redactor,
        ...(policy.instructions !== undefined ? { instructions: policy.instructions } : {}),
      });
      return { context: prepared.context };
    }
    const filtered: GatherResult = {
      ...result,
      references,
      totalTokens: references.reduce((sum, item) => sum + item.reference.tokens, 0),
    };
    const baseContext =
      fallback !== undefined
        ? `${buildContext(filtered, redactor, policy.instructions)}\n\n${fallback}`
        : buildContext(filtered, redactor, policy.instructions);
    const prepared = prepareRecallContext({
      sessionId: input.session.id,
      scope: filtered.scope,
      body: baseContext,
      sent: instructionsSent,
      redactor,
      ...(policy.instructions !== undefined ? { instructions: policy.instructions } : {}),
    });
    return {
      context: prepared.context,
      event: {
        type: 'recall.applied',
        query: filtered.query,
        scope: filtered.scope,
        references: filtered.references.map((item) => item.reference),
        latencyMs: now() - startedAt,
        redactionCount: filtered.redactionCount + prepared.redactionCount,
        injected: true,
      },
    };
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

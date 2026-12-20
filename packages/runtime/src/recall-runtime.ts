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
import { Cause, Duration, Effect } from 'effect';
import { awaitWithSignal, recallAbortError, throwIfAborted } from './recall/abort.ts';
import { redactSecrets } from './redact.ts';
import { buildSessionView, compileTranscript, resolveCompiledPointer } from './views/compiler.ts';
import type { CompiledTranscript } from './views/ir.ts';

export interface RecallRuntimeDeps {
  listSessions(): Session[];
  getSession(id: string): Session | undefined;
  searchStore(query: SessionSearchQuery): SessionSearchHit[];
  projectedMessages(id: string): Message[];
  headSeq(id: string): number;
  loadNative(session: Session, signal?: AbortSignal): Promise<Message[] | undefined>;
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

import { DEFAULT_RECALL, resolveRecallConfig } from './recall/config.ts';
import { buildContext, capabilityInstructions } from './recall/context.ts';
import { digestFromView } from './recall/digest.ts';
import { createGather } from './recall/gather.ts';
import { buildExplicitFallbackContext } from './recall/pointers.ts';
import { createRecallSearch } from './recall/rank.ts';
import type { GatherResult } from './recall/types.ts';

export { digestFromView };

export function createRecallRuntime(deps: RecallRuntimeDeps, defaultConfig?: RecallConfig) {
  const nativeCache = new Map<string, { stamp: string; messages: Message[] }>();
  const instructionsSent = new Set<string>();

  const loadTranscript = async (
    session: Session,
    opts: { source?: RecallSource; signal?: AbortSignal } = {},
  ): Promise<{ messages: Message[]; source: RecallSource; headSeq: number }> => {
    throwIfAborted(opts.signal);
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
        const loaded = await awaitWithSignal(deps.loadNative(session, opts.signal), opts.signal);
        throwIfAborted(opts.signal);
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
      const native = await awaitWithSignal(deps.loadNative(session, opts.signal), opts.signal);
      throwIfAborted(opts.signal);
      if (native !== undefined && native.length > 0) {
        return { messages: native, source: `native:${session.adapterId}`, headSeq };
      }
    }
    return { messages: projected, source: 'dirijen-log', headSeq };
  };

  const compileFor = async (
    session: Session,
    opts: { source?: RecallSource; redact?: boolean; signal?: AbortSignal } = {},
  ): Promise<CompiledTranscript> => {
    const loaded = await loadTranscript(session, opts);
    throwIfAborted(opts.signal);
    return compileTranscript({
      sessionId: session.id,
      messages: loaded.messages,
      projectionHeadSeq: loaded.headSeq,
      source: loaded.source,
      redact: opts.redact ?? true,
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

  const search = createRecallSearch({ deps, compileFor });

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
    const startedAt = deps.now();
    const config = resolveRecallConfig(defaultConfig, input.opts);
    const text = input.text.trim();
    const hasExplicitTimeoutOverride = input.opts?.timeoutMs !== undefined;
    const baseTimeoutMs = Math.max(10, Math.floor(config.timeoutMs ?? DEFAULT_RECALL.timeoutMs));
    const timeoutMs = hasExplicitTimeoutOverride ? baseTimeoutMs : Math.max(baseTimeoutMs, 10_000);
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
      const fallback = buildExplicitFallbackContext(deps.getSession, explicitRefs, new Set());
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
          reason,
          latencyMs: deps.now() - startedAt,
        },
      };
    }
    const result = attempt.result;
    const references = result.references;
    const includedIds = new Set(references.map((item) => item.reference.sessionId));
    const fallback = buildExplicitFallbackContext(deps.getSession, explicitRefs, includedIds);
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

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
import { redactSecrets } from './redact.ts';
import { buildSessionView, compileTranscript, resolveCompiledPointer } from './views/compiler.ts';
import type { CompiledTranscript } from './views/ir.ts';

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

  const search = createRecallSearch({ deps, compileFor });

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
            reason: 'timeout',
            latencyMs: deps.now() - startedAt,
          },
        };
      }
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
    } catch (error) {
      void error;
      const fallback = buildExplicitFallbackContext(deps.getSession, explicitRefs, new Set());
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

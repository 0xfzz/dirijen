/**
 * Running a turn, and coordinating open handles across turns.
 *
 * A turn is a fixed skeleton with swappable steps (Template Method):
 *
 *   begin()  ->  bind attention  ->  consume the adapter's events  ->  settle
 *
 * Handle lifecycle (open/reuse/reopen/grace-close) is delegated to `HandlePool`.
 */

import type {
  AdapterCtx,
  AgentAdapter,
  AgentEvent,
  AgentSession,
  AttentionBinding,
  AttentionRequestDraft,
  McpServerSpec,
  PromptOpts,
  RunOptions,
  RuntimeEvent,
  Session,
  StreamItem,
  Turn,
} from '@dirijen/protocol';
import { DirijenError, errorMessage } from '@dirijen/protocol';
import { Cause, Deferred, Effect, Fiber } from 'effect';
import {
  type AttentionRouter,
  addPendingAttention,
  removePendingAttention,
  syncPendingAttention,
} from '../../attention.ts';
import type { Bus } from '../../bus.ts';
import { RUNTIME_DEFAULTS } from '../../defaults.ts';
import type { MediaLimits, TranscriptLimits } from '../../limits.ts';
import { ingestToolEvent, type MediaStoreError } from '../../media.ts';
import { createSessionEventJournal } from './event-journal.ts';
import {
  createHandlePool,
  effectiveLaunch,
  type LiveHandleField,
  launchFor,
  type SessionLaunchOverride,
} from './handles.ts';
import type { Lifecycle } from './lifecycle.ts';
import type { EventReducer } from './reducer.ts';
import { consumeTurnEffect } from './turn-consume.ts';
import { endedState, launchFromOptions, linkSignals, mergeSignals, withPrelude } from './turn-helpers.ts';
import { createTurnIdAllocator, maxTurnSequence } from './turn-id.ts';

export { endedState, launchFor, mergeSignals };

/**
 * How long an interrupted live session gets to unwind on its own before the
 * handle is closed. A harness that honours `interrupt()` finishes in well under
 * this; one that does not is not allowed to keep a turn hanging forever.
 */
export const INTERRUPT_GRACE_MS = RUNTIME_DEFAULTS.handles.interruptGraceMs;

export interface TurnRunnerDeps {
  ctx: AdapterCtx;
  bus: Bus;
  router: AttentionRouter;
  lifecycle: Lifecycle;
  reduce: EventReducer;
  /** Is a human (or a policy) around to answer attention by default? */
  interactive: boolean;
  defaultTimeoutMs?: number;
  env?: Record<string, string>;
  /** Per-session in-memory launch overrides (`env` / `addDirs`). */
  launchOverrides?: (sessionId: string) => SessionLaunchOverride | undefined;
  /** Media ingest/store port for tool events emitted by the adapter. */
  mediaStore?: import('@dirijen/platform').MediaStorePort;
  /** Media ingestion limits (inline binary thresholds / redaction depth). */
  mediaLimits?: Partial<MediaLimits>;
  /** Transcript projection limits (iterator cleanup timeout). */
  transcriptLimits?: Partial<TranscriptLimits>;
  /** Called after a turn has fully finished, so a queued prompt can start. */
  onSettled?: (sessionId: string) => void;
  /** Host-injected session MCP specs (memory-only, capability-gated). */
  sessionMcpServers?: (session: Session, adapter: AgentAdapter) => readonly McpServerSpec[] | undefined;
  /** Called when a compaction completes so skill preload guidance can reset. */
  onCompactionCompleted?: (sessionId: string) => void;
  /** Overridable for tests; the production value is {@link INTERRUPT_GRACE_MS}. */
  interruptGraceMs?: number;
  /** Maximum simultaneously open long-lived handles before LRU eviction. */
  maxOpenHandles?: number;
  /** Idle lifetime of an open long-lived handle before `open()` sweeps it, in ms. */
  idleHandleTtlMs?: number;
  /** Highest turn sequence restored from the persisted log (falls back to bus history). */
  restoredTurnSequence?: number;
}

/** A turn in flight. */
interface LiveTurn {
  abort: AbortController;
  turn: Turn;
  /** Resolves once the turn has fully unwound (its process tree is gone). */
  settled: Promise<void>;
  markSettled(): void;
  fiber?: Fiber.Fiber<Turn, unknown>;
}

/** A started turn: its handle now, its outcome when `run()` resolves. */
export interface StartedTurn {
  turn: Turn;
  run(): Promise<Turn>;
}

export interface TurnRunner {
  /** Is a turn currently running for this session? */
  isRunning(sessionId: string): boolean;
  /** The running turn, if any. */
  current(sessionId: string): Turn | undefined;
  /** Mark the session working and publish the turn; call `run()` on the result. */
  start(
    session: Session,
    adapter: AgentAdapter,
    text: string,
    opts: PromptOpts,
    recall?: {
      beforeRun?: (signal?: AbortSignal) => Promise<{
        outboundText?: string;
        event?:
          | Omit<Extract<RuntimeEvent, { type: 'recall.applied' }>, 'sessionId' | 'turnId'>
          | Omit<Extract<RuntimeEvent, { type: 'recall.skipped' }>, 'sessionId' | 'turnId'>;
      }>;
    },
  ): StartedTurn;
  /** Abort a live turn. A no-op when none is running. */
  abort(sessionId: string, reason: string): void;
  /** Resolve once a session's live turn has unwound. */
  settled(sessionId: string): Promise<void>;
  /** The open handle for a session, if its harness process is being kept alive. */
  handleOf(sessionId: string): AgentSession | undefined;
  /** Open the long-lived handle if idle and collect its initial `bootstrap()` events. */
  prepareHandle(session: Session, adapter: AgentAdapter): Promise<AgentEvent[]>;
  /** Close a session's open handle (its harness process), if any. */
  closeHandle(sessionId: string): Promise<void>;
  /**
   * Apply a model or mode change to the live process, now. Only while idle: a turn
   * already running keeps what it started with, and the change lands on the next
   * turn instead. A handle that cannot apply it is left for the next turn to reopen.
   */
  applyLive(sessionId: string, field: LiveHandleField, value: string): Promise<AgentEvent[]>;
  /**
   * Run a between-turn operation on the session's handle, whose events are folded
   * into the session like a turn's (compaction, a shell command). `pick` returns the
   * stream, or `undefined` when the handle has no such operation.
   *
   * `tap` sees each event as it is folded, for a caller that must REPORT the
   * outcome ("compacted 64k -> 18k", "failed: nothing to compact") instead of
   * replaying the stream it just published. It observes; it cannot consume.
   */
  operation(
    session: Session,
    adapter: AgentAdapter,
    feature: string,
    pick: (handle: AgentSession) => AsyncIterable<AgentEvent> | undefined,
    tap?: (event: AgentEvent) => void,
  ): Promise<void>;
  /** Change one configuration option on an idle session's handle. */
  setConfig(
    session: Session,
    adapter: AgentAdapter,
    optionId: string,
    value: string | boolean,
  ): Promise<void>;
  /** Roll the handle back to just before `turnId`. */
  rollback(session: Session, adapter: AgentAdapter, turnId: string): Promise<void>;
  /** Abort every live turn and wait for all of them. */
  abortAll(reason: string): Promise<void>;
  /** Supervise a non-awaited prompt turn until it settles, logging failures. */
  runInBackground(started: StartedTurn): void;
  /** Close every open handle. Called once, at shutdown. */
  closeAll(): Promise<void>;
}

const isTurnStartedFor =
  (turnId: string) =>
  (
    item: StreamItem,
  ): item is Extract<StreamItem, { stream: 'agent' }> & {
    event: Extract<AgentEvent, { type: 'turn.started' }>;
  } =>
    item.stream === 'agent' && item.turnId === turnId && item.event.type === 'turn.started';

export function createTurnRunner(deps: TurnRunnerDeps): TurnRunner {
  const { ctx, bus, router, lifecycle } = deps;
  const journal = createSessionEventJournal({ bus, reduce: deps.reduce });
  const live = new Map<string, LiveTurn>();
  const background = new Set<Fiber.Fiber<void>>();
  const trackBackground = (fiber: Fiber.Fiber<void>): void => {
    background.add(fiber);
    void Effect.runPromise(Fiber.await(fiber)).then(
      () => background.delete(fiber),
      () => background.delete(fiber),
    );
  };
  // A handle is pinned while its session could still need the live process:
  // a turn is running, the session is starting/working/blocked, or a question
  // is outstanding. The pool never evicts those (see `handles.ts`).
  const handlePool = createHandlePool(ctx, deps.env, {
    ...(deps.sessionMcpServers !== undefined ? { sessionMcpServers: deps.sessionMcpServers } : {}),
    ...(deps.maxOpenHandles !== undefined ? { maxOpenHandles: deps.maxOpenHandles } : {}),
    ...(deps.idleHandleTtlMs !== undefined ? { idleHandleTtlMs: deps.idleHandleTtlMs } : {}),
    ...(deps.launchOverrides !== undefined ? { launchOverrides: deps.launchOverrides } : {}),
    isPinned: (sessionId) => {
      if (live.has(sessionId)) return true;
      let session: Session;
      try {
        session = lifecycle.require(sessionId);
      } catch {
        return false;
      }
      return (
        session.state === 'starting' ||
        session.state === 'working' ||
        session.state === 'blocked' ||
        session.pendingAttention.length > 0
      );
    },
  });
  const graceMs = deps.interruptGraceMs ?? INTERRUPT_GRACE_MS;
  // Turn ids are persisted, so the sequence must survive restart. Prefer the
  // log tail captured by the composition root; direct users fall back to the
  // bus mirror they already seeded for this runner.
  const restoredSequence = deps.restoredTurnSequence ?? maxTurnSequence(bus.items());
  const turnIds = createTurnIdAllocator(restoredSequence);

  const nextTurnId = (): string => turnIds.next();

  /** Let attention requests reach a human without blocking the process that raised them. */
  const bindAttention = (
    session: Session,
    adapter: AgentAdapter,
    signal: AbortSignal,
    opts: PromptOpts,
  ): AttentionBinding => {
    const structured = adapter.attention.structured;
    const interactive = (opts.interactive ?? deps.interactive) && structured;
    const timeoutMs = opts.timeoutMs ?? deps.defaultTimeoutMs;

    const onRequest = async (draft: AttentionRequestDraft) => {
      const request = router.raise({
        sessionId: session.id,
        generation: session.generation,
        adapterId: adapter.id,
        parentSessionId: session.parentSessionId,
        draft,
      });
      const bypassPermission = session.permissionMode === 'bypass' && draft.kind === 'permission';
      if (!bypassPermission) {
        addPendingAttention(session, request.id);
        // A turn-ending ask does not block the running turn — the harness is
        // finishing anyway — so that state is settled when the turn ends.
        if (draft.behaviour !== 'turn-ending' && session.state !== 'blocked') {
          lifecycle.setState(session, 'blocked');
        }
        lifecycle.touch(session);
      }

      const outcome = await router.awaitAnswer(request.id, {
        signal,
        onNoAnswer: session.onNoAnswer,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        interactive,
        ...(bypassPermission ? { bypassPermission: true } : {}),
        ...(request.meta !== undefined ? { intentExtra: request.meta } : {}),
      });
      // `deferred` means the harness already ENDED the turn (a turn-ending ask):
      // nothing to resume, the request stays pending and the answer becomes the
      // NEXT turn. Any other answer resumes this one: `blocked -> working`
      // (ch. 9 §9.4).
      if (
        !bypassPermission &&
        outcome.type !== 'deferred' &&
        session.state === 'blocked' &&
        !signal.aborted
      ) {
        removePendingAttention(session, request.id);
        lifecycle.setState(session, 'working');
      }
      return outcome;
    };

    return {
      canAsk: structured,
      interactive,
      onNoAnswer: session.onNoAnswer,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(session.preAuthorize ? { preAuthorize: session.preAuthorize } : {}),
      ...(structured ? { onRequest } : {}),
    };
  };

  const launchOptions = (
    session: Session,
    adapter: AgentAdapter,
    text: string,
    model: string | undefined,
    opts: PromptOpts,
    signal: AbortSignal,
    attention: AttentionBinding,
  ): RunOptions => {
    const hostMcpServers = deps.sessionMcpServers?.(session, adapter);
    const {
      effort: _sessionEffort,
      model: _sessionModel,
      ...launch
    } = effectiveLaunch(session, deps.env, deps.launchOverrides?.(session.id), {
      adapter,
      ...(hostMcpServers !== undefined ? { hostMcpServers } : {}),
    });
    return {
      ...launch,
      ...(model !== undefined ? { model } : {}),
      prompt: text,
      ...(opts.attachments !== undefined ? { attachments: opts.attachments } : {}),
      outputSchema: opts.outputSchema,
      ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
      signal,
      attention,
    };
  };

  /** Where a turn's events come from: the live handle, or a fresh process per turn. */
  const sourceFor = async (
    session: Session,
    adapter: AgentAdapter,
    options: RunOptions,
  ): Promise<AsyncIterable<AgentEvent>> => {
    if (!adapter.openSession) return adapter.run(options);
    const { handle, events } = await handlePool.syncForTurn(session, adapter, launchFromOptions(options));
    return withPrelude(events, handle.send(options));
  };

  /**
   * A request that outlives its turn is either:
   *   blocking     -> it died with the process, never leave it actionable
   *   turn-ending  -> STILL VALID: the agent asked and finished, so the answer is
   *                   the next turn, and a decision the user still owes.
   * Returns the ids that survive.
   */
  const releaseDeadRequests = (session: Session): void => {
    for (const requestId of [...session.pendingAttention]) {
      const record = router.get(requestId);
      if (record?.phase !== 'pending') continue;
      if (record.request.behaviour !== 'turn-ending') {
        router.release(requestId, { type: 'cancelled' });
      }
    }
    syncPendingAttention(session, (id) => router.get(id));
  };

  const settle = (session: Session, turn: Turn, stopReason: string): void => {
    releaseDeadRequests(session);
    turn.completedAt = ctx.clock.now();
    turn.stopReason = stopReason;
    turn.text = turn.text.trim();
    lifecycle.settleState(session, endedState(stopReason, session.pendingAttention.length > 0));
    lifecycle.touch(session);
  };

  const requireIdle = (sessionId: string, feature: string): void => {
    if (live.has(sessionId)) {
      throw new DirijenError(
        'INVALID_STATE',
        `cannot ${feature} while a turn is running`,
        'Interrupt the turn or wait for it to finish.',
      );
    }
  };

  return {
    isRunning: (sessionId) => live.has(sessionId),
    current: (sessionId) => live.get(sessionId)?.turn,
    handleOf: handlePool.get,
    closeHandle: handlePool.close,

    async applyLive(sessionId, field, value) {
      if (live.has(sessionId)) return [];
      return handlePool.applyLive(sessionId, field, value);
    },

    start(session, adapter, text, opts, recall) {
      session.generation += 1;
      delete session.error;

      const model = opts.model ?? session.model;
      const abort = new AbortController();
      const linkedSignal = linkSignals(abort.signal, opts.signal);
      const signal = linkedSignal.signal;
      const turn: Turn = {
        id: nextTurnId(),
        sessionId: session.id,
        prompt: text,
        startedAt: ctx.clock.now(),
        completedAt: null,
        stopReason: null,
        text: '',
        ...(model ? { model } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
      };
      const settledDeferred = Deferred.makeUnsafe<void>();
      const settled = Effect.runPromise(Deferred.await(settledDeferred)).catch(() => undefined);
      const entry: LiveTurn = {
        abort,
        turn,
        settled,
        markSettled: () => {
          Deferred.doneUnsafe(settledDeferred, Effect.void);
        },
      };
      live.set(session.id, entry);

      bus.publishRuntime(
        {
          type: 'prompt.submitted',
          sessionId: session.id,
          turnId: turn.id,
          text,
          ...(model ? { model } : {}),
          ...(opts.effort ? { effort: opts.effort } : {}),
          ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
        },
        session.id,
      );
      lifecycle.setState(session, 'working');

      const run = (): Promise<Turn> => {
        let stopReason = 'unknown';
        const finalize = Effect.gen(function* () {
          linkedSignal.dispose();
          if (live.get(session.id) === entry) live.delete(session.id);
          if (abort.signal.aborted && stopReason === 'unknown') stopReason = 'cancelled';
          try {
            settle(session, turn, stopReason);
          } catch (error) {
            ctx.log.error({
              msg: 'settling a turn failed',
              sessionId: session.id,
              error: errorMessage(error),
            });
          }
          if (stopReason === 'error' || stopReason === 'unknown') {
            yield* Effect.promise(() => handlePool.close(session.id)).pipe(
              Effect.catchCause((cause) => {
                if (!Cause.hasInterruptsOnly(cause)) {
                  ctx.log.error({
                    msg: 'closing handle after failed turn failed',
                    sessionId: session.id,
                    error: String(Cause.squash(cause)),
                  });
                }
                return Effect.void;
              }),
            );
          }
          handlePool.clearGraceTimer(session.id);
          try {
            deps.onSettled?.(session.id);
          } catch (error) {
            ctx.log.error({
              msg: 'onSettled failed after turn',
              sessionId: session.id,
              error: errorMessage(error),
            });
          }
        }).pipe(
          Effect.catchCause((cause) => {
            if (!Cause.hasInterruptsOnly(cause)) {
              ctx.log.error({
                msg: 'turn cleanup failed',
                sessionId: session.id,
                error: String(Cause.squash(cause)),
              });
            }
            return Effect.void;
          }),
          Effect.ensuring(Effect.sync(() => entry.markSettled())),
        );

        const program = Effect.gen(function* () {
          let recallOutcome:
            | {
                outboundText?: string;
                event?:
                  | Omit<Extract<RuntimeEvent, { type: 'recall.applied' }>, 'sessionId' | 'turnId'>
                  | Omit<Extract<RuntimeEvent, { type: 'recall.skipped' }>, 'sessionId' | 'turnId'>;
              }
            | undefined;
          if (recall?.beforeRun !== undefined) {
            const beforeRun = recall.beforeRun;
            recallOutcome = yield* Effect.tryPromise({
              try: () => beforeRun(signal),
              catch: (error) => error,
            }).pipe(
              Effect.catchCause((cause) => {
                if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
                return Effect.succeed(undefined);
              }),
            );
          }
          if (recallOutcome?.event !== undefined) {
            bus.publishRuntime(
              { ...recallOutcome.event, sessionId: session.id, turnId: turn.id },
              session.id,
            );
          }
          const outboundText = recallOutcome?.outboundText ?? text;
          const attention = bindAttention(session, adapter, signal, opts);
          const options = launchOptions(session, adapter, outboundText, model, opts, signal, attention);
          stopReason = yield* consumeTurnEffect(
            {
              ctx,
              bus,
              reduce: deps.reduce,
              ...(deps.mediaStore !== undefined ? { mediaStore: deps.mediaStore } : {}),
              ...(deps.mediaLimits !== undefined ? { mediaLimits: deps.mediaLimits } : {}),
              ...(deps.transcriptLimits !== undefined ? { transcriptLimits: deps.transcriptLimits } : {}),
              ...(deps.onCompactionCompleted !== undefined
                ? {
                    onEvent: (event: AgentEvent) => {
                      if (event.type === 'compaction' && event.status === 'completed') {
                        deps.onCompactionCompleted?.(session.id);
                      }
                    },
                  }
                : {}),
            },
            session,
            adapter,
            turn,
            () => sourceFor(session, adapter, options),
            signal,
          );
          return turn;
        }).pipe(Effect.ensuring(finalize));
        const fiber = Effect.runFork(program);
        entry.fiber = fiber;
        return Effect.runPromise(Fiber.join(fiber)).catch((error: unknown) => {
          if (abort.signal.aborted) return turn;
          throw error;
        });
      };
      return { turn, run };
    },

    abort(sessionId, reason) {
      const entry = live.get(sessionId);
      if (!entry) return;
      if (entry.abort.signal.aborted) return;
      entry.abort.abort(new DirijenError('INVALID_STATE', reason));
      entry.fiber?.interruptUnsafe();
      const open = handlePool.get(sessionId);
      const interrupt = open?.interrupt;
      if (interrupt) {
        const interruptTask = Effect.promise(() => interrupt.call(open)).pipe(
          Effect.catchCause((cause) => {
            if (!Cause.hasInterruptsOnly(cause)) {
              ctx.log.error({ msg: 'interrupt failed', sessionId, error: String(Cause.squash(cause)) });
            }
            return Effect.void;
          }),
        );
        trackBackground(Effect.runFork(interruptTask));
      }
      handlePool.scheduleGraceClose(sessionId, graceMs);
    },

    async settled(sessionId) {
      await live.get(sessionId)?.settled;
      live.delete(sessionId);
    },

    async operation(session, adapter, feature, pick, tap) {
      requireIdle(session.id, feature);
      const handle = await handlePool.ensure(session, adapter);
      const stream = pick(handle);
      if (!stream) throw new DirijenError('INVALID_STATE', `adapter '${adapter.id}' cannot ${feature}`);
      lifecycle.setState(session, 'working');
      try {
        for await (const rawEvent of stream) {
          const event = await ingestToolEvent(
            rawEvent,
            deps.mediaStore,
            (error: MediaStoreError) => {
              ctx.log.warn({ msg: 'media ingestion failed', sessionId: session.id, error: error.message });
            },
            deps.mediaLimits,
          );
          journal.publishAgent({ session, adapterId: adapter.id, event });
          tap?.(event);
        }
      } finally {
        lifecycle.settleState(session, 'idle');
        lifecycle.touch(session);
      }
    },

    async setConfig(session, adapter, optionId, value) {
      requireIdle(session.id, 'change a configuration option');
      const handle = await handlePool.ensure(session, adapter);
      if (!handle.setConfig) {
        throw new DirijenError('INVALID_STATE', `adapter '${adapter.id}' cannot change configuration live`);
      }
      await handle.setConfig(optionId, value);
    },

    async rollback(session, adapter, turnId) {
      requireIdle(session.id, 'roll back');
      const handle = await handlePool.forRollback(session, adapter);
      if (!handle?.rollback) {
        const hint = session.nativeId
          ? 'The harness conversation was reopened, and it cannot roll back.'
          : 'The session has no harness conversation yet; send a prompt first.';
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' has no session that can roll back`,
          hint,
        );
      }
      const started = bus.itemsFor(session.id).find(isTurnStartedFor(turnId));
      const nativeTurnId = started?.event.turnId;
      await handle.rollback({
        turnId,
        ...(nativeTurnId !== undefined ? { nativeTurnId } : {}),
      });
    },

    async prepareHandle(session, adapter) {
      if (live.has(session.id) || !adapter.openSession) return [];
      if (session.nativeId && !adapter.capabilities.resume) return [];
      const handle = await handlePool.ensure(session, adapter);
      if (!handle.bootstrap) return [];
      return handle.bootstrap();
    },

    async abortAll(reason) {
      const all = [...live.entries()];
      for (const [sessionId, entry] of all) {
        if (entry.abort.signal.aborted) continue;
        entry.abort.abort(new DirijenError('INVALID_STATE', reason));
        entry.fiber?.interruptUnsafe();
        const open = handlePool.get(sessionId);
        const interrupt = open?.interrupt;
        if (interrupt) {
          const interruptTask = Effect.promise(() => interrupt.call(open)).pipe(
            Effect.catchCause((cause) => {
              if (!Cause.hasInterruptsOnly(cause)) {
                ctx.log.error({ msg: 'interrupt failed', sessionId, error: String(Cause.squash(cause)) });
              }
              return Effect.void;
            }),
          );
          trackBackground(Effect.runFork(interruptTask));
        }
        handlePool.scheduleGraceClose(sessionId, graceMs);
      }
      await Promise.all(all.map(([, entry]) => entry.settled));
    },

    runInBackground(started) {
      const fiber = Effect.runFork(
        Effect.promise(() => started.run()).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) => {
            if (!Cause.hasInterruptsOnly(cause)) {
              ctx.log.error({
                msg: 'turn failed after prompt returned',
                sessionId: started.turn.sessionId,
                error: String(Cause.squash(cause)),
              });
            }
            return Effect.void;
          }),
        ),
      );
      trackBackground(fiber);
    },

    async closeAll() {
      await this.abortAll('runtime closing');
      for (const fiber of [...background]) {
        await Effect.runPromise(Fiber.interrupt(fiber)).catch((error: unknown) => {
          ctx.log.error({
            msg: 'interrupting background task during close failed',
            error: errorMessage(error),
          });
        });
      }
      background.clear();
      await handlePool.closeAll();
    },
  };
}

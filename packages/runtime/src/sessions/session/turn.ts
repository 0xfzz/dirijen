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
  PromptOpts,
  RunOptions,
  RuntimeEvent,
  Session,
  SessionLaunch,
  StreamItem,
  Turn,
} from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import type { AttentionRouter } from '../../attention.ts';
import type { Bus } from '../../bus.ts';
import {
  createHandlePool,
  effectiveLaunch,
  type LiveHandleField,
  launchFor,
  type SessionLaunchOverride,
} from './handles.ts';
import type { Lifecycle } from './lifecycle.ts';
import type { EventReducer } from './reducer.ts';

export { launchFor };

/**
 * How long an interrupted live session gets to unwind on its own before the
 * handle is closed. A harness that honours `interrupt()` finishes in well under
 * this; one that does not is not allowed to keep a turn hanging forever.
 */
export const INTERRUPT_GRACE_MS = 5000;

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
  /** Called after a turn has fully finished, so a queued prompt can start. */
  onSettled?: (sessionId: string) => void;
  /** Overridable for tests; the production value is {@link INTERRUPT_GRACE_MS}. */
  interruptGraceMs?: number;
  /** Maximum simultaneously open long-lived handles before LRU eviction. */
  maxOpenHandles?: number;
  /** Idle lifetime of an open long-lived handle before `open()` sweeps it, in ms. */
  idleHandleTtlMs?: number;
}

/** A turn in flight. */
interface LiveTurn {
  abort: AbortController;
  turn: Turn;
  /** Resolves once the turn has fully unwound (its process tree is gone). */
  settled: Promise<void>;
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
      beforeRun?: () => Promise<{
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
  applyLive(sessionId: string, field: LiveHandleField, value: string): Promise<void>;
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
  /** Close every open handle. Called once, at shutdown. */
  closeAll(): Promise<void>;
}

/** Compose two abort signals without leaking listeners. */
export function mergeSignals(a: AbortSignal, b: AbortSignal | undefined): AbortSignal {
  if (!b) return a;
  if (b.aborted) return b;
  const controller = new AbortController();
  const abort = (source: AbortSignal): void => controller.abort(source.reason);
  if (a.aborted) abort(a);
  a.addEventListener('abort', () => abort(a), { once: true });
  b.addEventListener('abort', () => abort(b), { once: true });
  return controller.signal;
}

/** How a finished turn leaves the session. */
export function endedState(stopReason: string, hasSurvivingQuestion: boolean): Session['state'] {
  if (stopReason === 'cancelled') return 'cancelled';
  if (stopReason === 'error') return 'errored';
  // A turn-ending ask: the turn is over but a question is outstanding, so the
  // session is `blocked` — visible and promptable because no turn
  // is running (see `assertPromptable`).
  return hasSurvivingQuestion ? 'blocked' : 'idle';
}

/** The launch facts inside a turn's options: everything except the per-turn parts. */
const launchFromOptions = (options: RunOptions): SessionLaunch => ({
  sessionId: options.sessionId,
  cwd: options.cwd,
  ...(options.model !== undefined ? { model: options.model } : {}),
  ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
  ...(options.effort !== undefined ? { effort: options.effort } : {}),
  ...(options.addDirs !== undefined ? { addDirs: options.addDirs } : {}),
  ...(options.resume !== undefined ? { resume: options.resume } : {}),
  ...(options.fork !== undefined ? { fork: options.fork } : {}),
  ...(options.mcpServers !== undefined ? { mcpServers: options.mcpServers } : {}),
  ...(options.env !== undefined ? { env: options.env } : {}),
});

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
  const live = new Map<string, LiveTurn>();
  // A handle is pinned while its session could still need the live process:
  // a turn is running, the session is starting/working/blocked, or a question
  // is outstanding. The pool never evicts those (see `handles.ts`).
  const handlePool = createHandlePool(ctx, deps.env, {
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
  let turnCounter = 0;

  const nextTurnId = (): string => {
    turnCounter += 1;
    return `turn_${turnCounter}`;
  };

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
        if (!session.pendingAttention.includes(request.id)) session.pendingAttention.push(request.id);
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
        session.pendingAttention = session.pendingAttention.filter((id) => id !== request.id);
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
    text: string,
    model: string | undefined,
    opts: PromptOpts,
    signal: AbortSignal,
    attention: AttentionBinding,
  ): RunOptions => {
    const {
      effort: _sessionEffort,
      model: _sessionModel,
      ...launch
    } = effectiveLaunch(session, deps.env, deps.launchOverrides?.(session.id));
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
    const handle = await handlePool.resolveForTurn(session, adapter, launchFromOptions(options));
    return handle.send(options);
  };

  /**
   * Drive the adapter to completion, folding every event into the turn and the
   * session. Returns the stop reason; never throws for a caller-visible failure.
   */
  const consume = async (
    session: Session,
    adapter: AgentAdapter,
    turn: Turn,
    source: () => Promise<AsyncIterable<AgentEvent>>,
    signal: AbortSignal,
  ): Promise<string> => {
    let stopReason = 'unknown';
    // Lifetimes opened by this turn and not yet closed. A background task (or
    // subagent) may legitimately outlive a NORMAL turn end — the harness
    // resumes the agent when it finishes — so these are only reconciled when
    // the turn ends ABNORMALLY (hard interrupt, crash, process death): then
    // nothing will ever deliver their finish, and leaving them `running`
    // strands a spinner in the transcript forever. Transports that track
    // their own open lifetimes (the ACP hold) close theirs first; whatever
    // is still open here is what they missed, and this is the backstop.
    const openTasks = new Set<string>();
    const openSubagents = new Set<string>();
    const closeOpenLifetimes = (): void => {
      if (openTasks.size === 0 && openSubagents.size === 0) return;
      const publish = (event: AgentEvent): void => {
        const item = bus.publishAgent({
          sessionId: session.id,
          adapterId: adapter.id,
          parentSessionId: session.parentSessionId,
          turnId: turn.id,
          event,
        });
        session.lastSeq = item.seq;
        deps.reduce(session, event);
      };
      for (const taskId of openTasks) publish({ type: 'task.finished', taskId, status: 'cancelled' });
      for (const agentId of openSubagents)
        publish({ type: 'subagent.finished', agentId, status: 'cancelled' });
      const parts: string[] = [];
      if (openTasks.size > 0) {
        parts.push(
          `${openTasks.size} background task${openTasks.size === 1 ? ' was' : 's were'} still running`,
        );
      }
      if (openSubagents.size > 0) {
        parts.push(
          `${openSubagents.size} subagent${openSubagents.size === 1 ? ' was' : 's were'} still running`,
        );
      }
      publish({
        type: 'notice',
        level: 'warning',
        message: `the turn ended while ${parts.join(', ')} — marked cancelled in the transcript`,
      });
      openTasks.clear();
      openSubagents.clear();
    };
    try {
      for await (const event of await source()) {
        const item = bus.publishAgent({
          sessionId: session.id,
          adapterId: adapter.id,
          parentSessionId: session.parentSessionId,
          turnId: turn.id,
          event,
        });
        session.lastSeq = item.seq;
        deps.reduce(session, event);

        if (event.type === 'task.started') openTasks.add(event.taskId);
        else if (event.type === 'task.finished') openTasks.delete(event.taskId);
        else if (event.type === 'subagent.started') openSubagents.add(event.agentId);
        else if (event.type === 'subagent.finished') openSubagents.delete(event.agentId);

        if (event.type === 'session.started' && event.model) turn.model = event.model;
        if (event.type === 'text.delta' && !event.agentId) turn.text += event.text;
        if (event.type === 'turn.completed') {
          stopReason = event.stopReason;
          turn.stopReason = event.stopReason;
          if (event.structured !== undefined) turn.structured = event.structured;
        }
        // A FATAL error EVENT ends the turn too, not just a thrown one.
        if (event.type === 'error' && event.fatal) stopReason = 'error';
      }
    } catch (error) {
      if (!signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        session.error = message;
        bus.publishAgent({
          sessionId: session.id,
          adapterId: adapter.id,
          parentSessionId: session.parentSessionId,
          turnId: turn.id,
          event: { type: 'error', message, fatal: true },
        });
        stopReason = 'error';
      }
    }
    // Caller-initiated aborts must win over any refusal reported by the harness.
    const finalReason = signal.aborted ? 'cancelled' : stopReason;
    // Abnormal end: nothing will ever finish what this turn opened (the
    // process is being torn down, grace-closed, or already gone), so close
    // its lifetimes here rather than stranding them at `running`. A normal
    // completion leaves them open for the harness's own later finish.
    if (finalReason === 'cancelled' || finalReason === 'error' || finalReason === 'unknown') {
      closeOpenLifetimes();
    }
    return finalReason;
  };

  /**
   * A request that outlives its turn is either:
   *   blocking     -> it died with the process, never leave it actionable
   *   turn-ending  -> STILL VALID: the agent asked and finished, so the answer is
   *                   the next turn, and a decision the user still owes.
   * Returns the ids that survive.
   */
  const releaseDeadRequests = (session: Session): string[] => {
    const surviving: string[] = [];
    for (const requestId of [...session.pendingAttention]) {
      const record = router.get(requestId);
      if (record?.phase !== 'pending') continue;
      if (record.request.behaviour === 'turn-ending') surviving.push(requestId);
      else router.release(requestId, { type: 'cancelled' });
    }
    return surviving;
  };

  const settle = (session: Session, turn: Turn, stopReason: string): void => {
    session.pendingAttention = releaseDeadRequests(session);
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
      if (live.has(sessionId)) return;
      await handlePool.applyLive(sessionId, field, value);
    },

    start(session, adapter, text, opts, recall) {
      session.generation += 1;
      delete session.error;

      const model = opts.model ?? session.model;
      const abort = new AbortController();
      const signal = mergeSignals(abort.signal, opts.signal);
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
      let markSettled!: () => void;
      const settled = new Promise<void>((resolve) => {
        markSettled = resolve;
      });
      live.set(session.id, { abort, turn, settled });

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

      const run = async (): Promise<Turn> => {
        const recallOutcome =
          recall?.beforeRun !== undefined ? await recall.beforeRun().catch(() => undefined) : undefined;
        if (recallOutcome?.event !== undefined) {
          const event = recallOutcome.event;
          if (event.type === 'recall.applied') {
            bus.publishRuntime({ ...event, sessionId: session.id, turnId: turn.id }, session.id);
          } else {
            bus.publishRuntime({ ...event, sessionId: session.id, turnId: turn.id }, session.id);
          }
        }
        const outboundText = recallOutcome?.outboundText ?? text;
        const attention = bindAttention(session, adapter, signal, opts);
        const options = launchOptions(session, outboundText, model, opts, signal, attention);
        let stopReason = 'unknown';
        try {
          stopReason = await consume(
            session,
            adapter,
            turn,
            () => sourceFor(session, adapter, options),
            signal,
          );
        } finally {
          live.delete(session.id);
          markSettled();
          settle(session, turn, stopReason);
          // A failed harness process cannot be trusted with the next turn.
          if (stopReason === 'error' || stopReason === 'unknown') await handlePool.close(session.id);
          handlePool.clearGraceTimer(session.id);
          deps.onSettled?.(session.id);
        }
        return turn;
      };
      return { turn, run };
    },

    abort(sessionId, reason) {
      const entry = live.get(sessionId);
      if (!entry) return;
      entry.abort.abort(new DirijenError('INVALID_STATE', reason));
      const open = handlePool.get(sessionId);
      if (open) {
        void open.interrupt?.().catch((error: unknown) => {
          ctx.log.error({ msg: 'interrupt failed', sessionId, error: String(error) });
        });
        handlePool.scheduleGraceClose(sessionId, graceMs);
      }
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
        for await (const event of stream) {
          bus.publishAgent({
            sessionId: session.id,
            adapterId: adapter.id,
            parentSessionId: session.parentSessionId,
            event,
          });
          deps.reduce(session, event);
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
      const all = [...live.values()];
      for (const entry of all) entry.abort.abort(new DirijenError('INVALID_STATE', reason));
      await Promise.all(all.map((entry) => entry.settled));
      live.clear();
    },

    closeAll: handlePool.closeAll,
  };
}

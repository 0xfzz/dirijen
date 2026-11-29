/**
 * Running a turn, and holding a session open between turns.
 *
 * A turn is a fixed skeleton with swappable steps (Template Method):
 *
 *   begin()  ->  bind attention  ->  consume the adapter's events  ->  settle
 *
 * An adapter with `openSession` gets ONE live handle per session. Its turns go to
 * `handle.send` and reuse the same harness process; an adapter with only `run` gets
 * a process per turn, as before. The runner owns the table of live turns and the
 * table of open handles; nothing else mutates either.
 */

import type {
  AgentAdapter,
  AgentSession,
  AttentionBinding,
  AttentionRequestDraft,
  RunOptions,
  SessionLaunch,
} from '../../contract/adapter.ts';
import type { PromptOpts, Session, Turn } from '../../contract/api.ts';
import type { AgentEvent } from '../../contract/events.ts';
import type { AttentionRouter } from '../attention.ts';
import type { Bus } from '../bus.ts';
import type { CoreCtx } from '../ctx.ts';
import { DirijenError } from '../errors.ts';
import type { Lifecycle } from './lifecycle.ts';
import type { EventReducer } from './reducer.ts';

/**
 * How long an interrupted live session gets to unwind on its own before the
 * handle is closed. A harness that honours `interrupt()` finishes in well under
 * this; one that does not is not allowed to keep a turn hanging forever.
 */
export const INTERRUPT_GRACE_MS = 5000;

export interface TurnRunnerDeps {
  ctx: CoreCtx;
  bus: Bus;
  router: AttentionRouter;
  lifecycle: Lifecycle;
  reduce: EventReducer;
  /** Is a human (or a policy) around to answer attention by default? */
  interactive: boolean;
  defaultTimeoutMs?: number;
  env?: Record<string, string>;
  /** Called after a turn has fully finished, so a queued prompt can start. */
  onSettled?: (sessionId: string) => void;
  /** Overridable for tests; the production value is {@link INTERRUPT_GRACE_MS}. */
  interruptGraceMs?: number;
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

/** An open long-lived session, with the launch facts it was opened with. */
interface HandleEntry {
  handle: AgentSession;
  model?: string;
  mode?: string;
}

export interface TurnRunner {
  /** Is a turn currently running for this session? */
  isRunning(sessionId: string): boolean;
  /** The running turn, if any. */
  current(sessionId: string): Turn | undefined;
  /** Mark the session working and publish the turn; call `run()` on the result. */
  start(session: Session, adapter: AgentAdapter, text: string, opts: PromptOpts): StartedTurn;
  /** Abort a live turn. A no-op when none is running. */
  abort(sessionId: string, reason: string): void;
  /** Resolve once a session's live turn has unwound. */
  settled(sessionId: string): Promise<void>;
  /** The open handle for a session, if its harness process is being kept alive. */
  handleOf(sessionId: string): AgentSession | undefined;
  /** Close a session's open handle (its harness process), if any. */
  closeHandle(sessionId: string): Promise<void>;
  /**
   * Apply a model or mode change to the live process, now. Only while idle: a turn
   * already running keeps what it started with, and the change lands on the next
   * turn instead. A handle that cannot apply it is left for the next turn to reopen.
   */
  applyLive(sessionId: string, field: 'model' | 'mode', value: string): Promise<void>;
  /**
   * Run a between-turn operation on the session's handle, whose events are folded
   * into the session like a turn's (compaction, a shell command). `pick` returns the
   * stream, or `undefined` when the handle has no such operation.
   */
  operation(
    session: Session,
    adapter: AgentAdapter,
    feature: string,
    pick: (handle: AgentSession) => AsyncIterable<AgentEvent> | undefined,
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
  // session is `blocked` — visible, sorted first, and promptable because no turn
  // is running (see `assertPromptable`).
  return hasSurvivingQuestion ? 'blocked' : 'done';
}

/** The launch facts of a session, as a long-lived handle is opened with them. */
export function launchFor(session: Session, env: Record<string, string> | undefined): SessionLaunch {
  return {
    sessionId: session.id,
    cwd: session.cwd,
    model: session.model,
    permissionMode: session.permissionMode,
    addDirs: undefined,
    resume: session.nativeId ?? undefined,
    fork: session.forkFrom ?? undefined,
    mcpServers: session.mcpServers,
    env,
  };
}

/** The launch facts inside a turn's options: everything except the per-turn parts. */
const launchFromOptions = (options: RunOptions): SessionLaunch => ({
  sessionId: options.sessionId,
  cwd: options.cwd,
  model: options.model,
  permissionMode: options.permissionMode,
  addDirs: options.addDirs,
  resume: options.resume,
  fork: options.fork,
  mcpServers: options.mcpServers,
  env: options.env,
});

export function createTurnRunner(deps: TurnRunnerDeps): TurnRunner {
  const { ctx, bus, router, lifecycle } = deps;
  const live = new Map<string, LiveTurn>();
  const handles = new Map<string, HandleEntry>();
  const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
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
      if (!session.pendingAttention.includes(request.id)) session.pendingAttention.push(request.id);
      // A turn-ending ask does not block the running turn — the harness is
      // finishing anyway — so that state is settled when the turn ends.
      if (draft.behaviour !== 'turn-ending' && session.state !== 'blocked') {
        lifecycle.setState(session, 'blocked');
      }
      lifecycle.touch(session);

      const outcome = await router.awaitAnswer(request.id, {
        signal,
        onNoAnswer: session.onNoAnswer,
        timeoutMs,
        interactive,
        intentExtra: request.meta,
      });
      // `deferred` means the harness already ENDED the turn (a turn-ending ask):
      // nothing to resume, the request stays pending and the answer becomes the
      // NEXT turn. Any other answer resumes this one: `blocked -> working`
      // (ch. 9 §9.4).
      if (outcome.type !== 'deferred' && session.state === 'blocked' && !signal.aborted) {
        session.pendingAttention = session.pendingAttention.filter((id) => id !== request.id);
        lifecycle.setState(session, 'working');
      }
      return outcome;
    };

    return {
      canAsk: structured,
      interactive,
      onNoAnswer: session.onNoAnswer,
      timeoutMs,
      preAuthorize: session.preAuthorize ?? undefined,
      onRequest: structured ? onRequest : undefined,
    };
  };

  const launchOptions = (
    session: Session,
    text: string,
    model: string | undefined,
    opts: PromptOpts,
    signal: AbortSignal,
    attention: AttentionBinding,
  ): RunOptions => ({
    ...launchFor(session, deps.env),
    model,
    prompt: text,
    // A fork is taken on the FIRST turn only: the branch happens, the harness
    // reports its own id, and the reducer clears `forkFrom`.
    attachments: opts.attachments,
    outputSchema: opts.outputSchema,
    effort: opts.effort,
    signal,
    attention,
  });

  /** Open a long-lived handle for a session. */
  const openHandle = async (
    session: Session,
    adapter: AgentAdapter,
    launch: SessionLaunch,
  ): Promise<HandleEntry> => {
    if (!adapter.openSession) {
      throw new DirijenError('INVALID_STATE', `adapter '${adapter.id}' has no long-lived session`);
    }
    // Reopening a session that already has a harness id continues it, which needs resume.
    if (session.nativeId && !adapter.capabilities.resume) {
      throw new DirijenError(
        'INVALID_STATE',
        `adapter '${adapter.id}' cannot resume, so its live session cannot be reopened`,
        'capabilities.resume is false; start a new session instead.',
      );
    }
    const handle = await adapter.openSession(launch);
    const entry: HandleEntry = { handle, model: launch.model, mode: launch.permissionMode };
    handles.set(session.id, entry);
    // A new harness conversation: its id is known now if the harness says so, else
    // on its first event (the reducer records it then).
    if (!session.nativeId && handle.nativeId) {
      session.nativeId = handle.nativeId;
      session.forkFrom = null;
    }
    return entry;
  };

  const closeHandleNow = async (sessionId: string): Promise<void> => {
    clearTimeout(graceTimers.get(sessionId));
    graceTimers.delete(sessionId);
    const entry = handles.get(sessionId);
    if (!entry) return;
    handles.delete(sessionId);
    try {
      await entry.handle.close();
    } catch (error) {
      ctx.log.error({ msg: 'closing a live session failed', sessionId, error: String(error) });
    }
  };

  /**
   * The handle a turn should run on. Reuses the open one when its launch facts still
   * hold; applies a model or mode change in place when the handle can; otherwise
   * closes it and reopens the same conversation with resume.
   */
  const handleFor = async (
    session: Session,
    adapter: AgentAdapter,
    options: RunOptions,
  ): Promise<AgentSession> => {
    const launch = launchFromOptions(options);
    let entry = handles.get(session.id);
    if (entry) {
      const modelSame = entry.model === launch.model;
      const modeSame = entry.mode === launch.permissionMode;
      const modelCanApply = modelSame || (launch.model !== undefined && entry.handle.setModel !== undefined);
      const modeCanApply =
        modeSame || (launch.permissionMode !== undefined && entry.handle.setMode !== undefined);
      if (modelCanApply && modeCanApply) {
        if (!modelSame && launch.model !== undefined) {
          await entry.handle.setModel?.(launch.model);
          entry.model = launch.model;
        }
        if (!modeSame && launch.permissionMode !== undefined) {
          await entry.handle.setMode?.(launch.permissionMode);
          entry.mode = launch.permissionMode;
        }
      } else {
        await closeHandleNow(session.id);
        entry = undefined;
      }
    }
    if (!entry) entry = await openHandle(session, adapter, launch);
    return entry.handle;
  };

  /** Where a turn's events come from: the live handle, or a fresh process per turn. */
  const sourceFor = async (
    session: Session,
    adapter: AgentAdapter,
    options: RunOptions,
  ): Promise<AsyncIterable<AgentEvent>> => {
    if (!adapter.openSession) return adapter.run(options);
    const handle = await handleFor(session, adapter, options);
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
    const publishError = (message: string): void => {
      bus.publishAgent({
        sessionId: session.id,
        adapterId: adapter.id,
        parentSessionId: session.parentSessionId,
        turnId: turn.id,
        event: { type: 'error', message, fatal: true },
      });
    };

    let stopReason = 'unknown';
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

        if (event.type === 'session.started' && event.model) turn.model = event.model;
        if (event.type === 'text.delta' && !event.agentId) turn.text += event.text;
        if (event.type === 'turn.completed') {
          stopReason = event.stopReason;
          turn.stopReason = event.stopReason;
          // The whole point of an output schema is this object; dropping it here
          // would leave only concatenated prose.
          if (event.structured !== undefined) turn.structured = event.structured;
        }
        // A FATAL error EVENT ends the turn too, not just a thrown one. An adapter
        // that reports "the harness died" as an event must not leave the session
        // looking `done`. A non-fatal error is a report only.
        if (event.type === 'error' && event.fatal) stopReason = 'error';
      }
    } catch (error) {
      if (!signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        session.error = message;
        publishError(message);
        return 'error';
      }
    }
    // An abort is ALWAYS caller-initiated — an interrupt, a close, a dispose, or
    // the caller's own signal — so it names the outcome. It must win over the
    // harness's own stopReason: a harness we just answered `cancelled` may finish
    // by reporting a refusal, which would relabel a user's interrupt as the
    // harness's decision.
    return signal.aborted ? 'cancelled' : stopReason;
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
    // How the turn ended is derived truth, so recording it must never fail.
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

  /** The session's open handle, opening one from its launch facts if none is open. */
  const ensureHandle = async (session: Session, adapter: AgentAdapter): Promise<AgentSession> => {
    const entry =
      handles.get(session.id) ?? (await openHandle(session, adapter, launchFor(session, deps.env)));
    return entry.handle;
  };

  return {
    isRunning: (sessionId) => live.has(sessionId),

    current: (sessionId) => live.get(sessionId)?.turn,

    handleOf: (sessionId) => handles.get(sessionId)?.handle,

    closeHandle: closeHandleNow,

    async applyLive(sessionId, field, value) {
      const entry = handles.get(sessionId);
      if (!entry || live.has(sessionId)) return;
      if (field === 'model') {
        if (!entry.handle.setModel) return;
        await entry.handle.setModel(value);
        entry.model = value;
      } else {
        if (!entry.handle.setMode) return;
        await entry.handle.setMode(value);
        entry.mode = value;
      }
    },

    start(session, adapter, text, opts) {
      // A turn is a new generation, so an answer left over from the previous turn
      // can never be applied (§9.5). With a live handle the harness process is the
      // same, but the attention channel is per turn, so the rule still holds.
      session.generation += 1;
      session.seen = false;
      session.error = undefined;

      // A per-turn model applies to this turn only; the session's selection is the default.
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
        },
        session.id,
      );
      lifecycle.setState(session, 'working');

      const run = async (): Promise<Turn> => {
        const attention = bindAttention(session, adapter, signal, opts);
        const options = launchOptions(session, text, model, opts, signal, attention);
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
          // A failed harness process cannot be trusted with the next turn. An
          // interrupted one is fine: its handle is still the same conversation.
          if (stopReason === 'error' || stopReason === 'unknown') await closeHandleNow(session.id);
          if (graceTimers.has(session.id)) {
            clearTimeout(graceTimers.get(session.id));
            graceTimers.delete(session.id);
          }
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
      // A live harness is asked to stop its own turn first. If it does not unwind in
      // time, the handle is closed, which is what finally ends the turn.
      const open = handles.get(sessionId);
      if (open) {
        void open.handle.interrupt?.().catch((error: unknown) => {
          ctx.log.error({ msg: 'interrupt failed', sessionId, error: String(error) });
        });
        // Not unref'd: the turn must settle, so the process stays up for the grace period.
        graceTimers.set(
          sessionId,
          setTimeout(() => void closeHandleNow(sessionId), graceMs),
        );
      }
    },

    async settled(sessionId) {
      await live.get(sessionId)?.settled;
      live.delete(sessionId);
    },

    async operation(session, adapter, feature, pick) {
      requireIdle(session.id, feature);
      const handle = await ensureHandle(session, adapter);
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
        }
      } finally {
        lifecycle.settleState(session, 'idle');
        lifecycle.touch(session);
      }
    },

    async setConfig(session, adapter, optionId, value) {
      requireIdle(session.id, 'change a configuration option');
      const handle = await ensureHandle(session, adapter);
      if (!handle.setConfig) {
        throw new DirijenError('INVALID_STATE', `adapter '${adapter.id}' cannot change configuration live`);
      }
      await handle.setConfig(optionId, value);
    },

    async rollback(session, adapter, turnId) {
      requireIdle(session.id, 'roll back');
      // A rollback changes the harness's conversation, so it needs that conversation: the
      // open handle, or one reopened from the session's harness id with resume. A session
      // the harness has no id for has no conversation to roll back yet.
      const entry =
        handles.get(session.id) ??
        (session.nativeId ? await openHandle(session, adapter, launchFor(session, deps.env)) : undefined);
      if (!entry?.handle.rollback) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' has no session that can roll back`,
          session.nativeId
            ? 'The harness conversation was reopened, and it cannot roll back.'
            : 'The session has no harness conversation yet; send a prompt first.',
        );
      }
      // The harness addresses its own turns, so pass the native id of this one as
      // the harness reported it on `turn.started`, alongside core's id.
      const started = bus
        .items()
        .find(
          (item) => item.stream === 'agent' && item.turnId === turnId && item.event.type === 'turn.started',
        );
      const nativeTurnId =
        started && started.stream === 'agent' && started.event.type === 'turn.started'
          ? started.event.turnId
          : undefined;
      await entry.handle.rollback({ turnId, nativeTurnId });
    },

    async abortAll(reason) {
      const all = [...live.values()];
      for (const entry of all) entry.abort.abort(new DirijenError('INVALID_STATE', reason));
      // Do not return until every harness process tree is gone.
      await Promise.all(all.map((entry) => entry.settled));
      live.clear();
    },

    async closeAll() {
      for (const sessionId of [...handles.keys()]) await closeHandleNow(sessionId);
    },
  };
}

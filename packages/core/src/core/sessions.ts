/**
 * The session manager — a thin facade over the `session/` modules.
 *
 * Pattern notes, since this is the file a reader will open first:
 *   - Facade: `Sessions` is the one public surface; each method validates with
 *     `guards`, writes state through `lifecycle`, and delegates the heavy work.
 *   - It receives an `AgentAdapter` **value** and never imports `adapters/`, so
 *     the port stays one-way (Ports & Adapters).
 *   - Collaborators are built once and injected (`factory`, `lifecycle`, `models`,
 *     `reduce`, `queue`, `turns`), so each is testable without a runtime.
 *   - Attention travels as **values** (`Acceptance`), never exceptions.
 *   - All I/O is `ctx`.
 */

import type { AgentAdapter, Model, NativeHistoryPage, NativeSessionInfo } from '../contract/adapter.ts';
import type {
  CompactionOutcome,
  CreateSession,
  ForkOptions,
  MessageOpts,
  Prompt,
  PromptOpts,
  Session,
  SessionFilter,
  Turn,
} from '../contract/api.ts';
import type { Command } from '../contract/commands.ts';
import type { ConfigOption, DirijenEvent } from '../contract/events.ts';
import type { McpServerStatus } from '../contract/mcp.ts';
import type { Message } from '../contract/message.ts';
import type { AttentionRouter } from './attention.ts';
import type { Bus } from './bus.ts';
import type { CoreCtx } from './ctx.ts';
import { DirijenError } from './errors.ts';
import type { PolicyEngine } from './policy.ts';
import type { Registry } from './registry.ts';
import { createSessionFactory } from './session/factory.ts';
import {
  assertKnownMode,
  assertLaunchable,
  assertPromptable,
  assertSelectable,
  assertTurnOptions,
  type DeclaredCapability,
  type GatingCapability,
  requireCapability,
  requireDeclared,
} from './session/guards.ts';
import type { LiveHandleField } from './session/handles.ts';
import { createLifecycle } from './session/lifecycle.ts';
import { resolveSessionMcp } from './session/mcp.ts';
import { createModelCatalog } from './session/models.ts';
import { createPromptQueue } from './session/queue.ts';
import { createEventReducer } from './session/reducer.ts';
import { createTurnRunner } from './session/turn.ts';
import type { Store } from './store.ts';
import { project } from './transcript.ts';

export interface SessionsOptions {
  ctx: CoreCtx;
  store: Store;
  bus: Bus;
  router: AttentionRouter;
  registry: Registry;
  policy: PolicyEngine;
  /** Dev: illegal FSM transitions throw. Prod: they log. */
  strict: boolean;
  /** Is a human (or a policy) around to answer attention by default? */
  interactive: boolean;
  env?: Record<string, string>;
  defaultOnNoAnswer: 'deny' | 'cancel' | 'defer' | 'allow_once';
  defaultTimeoutMs?: number;
  /** Overridable for tests; see `INTERRUPT_GRACE_MS`. */
  interruptGraceMs?: number;
}

export interface Sessions {
  create(init: CreateSession): Session;
  get(id: string): Session;
  list(filter?: SessionFilter): Session[];
  prompt(id: string, prompt: Prompt | string, opts?: PromptOpts): Promise<Turn>;
  setModel(id: string, model: string | null): Promise<Session>;
  /** Change the autonomy mode for FUTURE turns. Gated by `capabilities.modes`. */
  setMode(id: string, permissionMode: string | null): Promise<Session>;
  /** The command catalogue this session's harness advertised. */
  commands(id: string): Command[];
  /** Branch a session into a new one. Gated by `capabilities.fork`. */
  fork(id: string, init?: ForkOptions): Session;
  /** Resume the most recently updated session matching `filter`. */
  resumeLatest(filter?: SessionFilter): Promise<Session>;
  /** Cached model list for an adapter; see `adapters.models()`. */
  models(adapterId: string, opts?: { refresh?: boolean }): Promise<Model[]>;
  interrupt(id: string): Promise<void>;
  steer(id: string, text: string): Promise<void>;
  resume(id: string): Promise<Session>;
  close(id: string): Promise<void>;
  messages(id: string, opts?: MessageOpts): Message[];
  /** Summarise the session's context. Gated by `capabilities.compact`. */
  compact(id: string): Promise<CompactionOutcome>;
  setConfig(id: string, optionId: string, value: string | boolean): Promise<Session>;
  shell(id: string, command: string): Promise<void>;
  stopTask(id: string, taskId: string): Promise<void>;
  /** MCP servers discovered or live-reported for this session (`{ refresh: true }` re-queries). */
  mcpServers(id: string, opts?: { refresh?: boolean }): Promise<McpServerStatus[]>;
  /** Hydrate pre-turn session metadata (offline commands, MCP servers, context window, optional handle warmup). */
  prepare(id: string, opts?: { warmup?: boolean }): Promise<Session>;
  /** Offline-discoverable slash commands and skills for an adapter + cwd. */
  adapterCommands(adapterId: string, opts?: { cwd?: string }): Promise<Command[]>;
  /** Config-discovered MCP servers for an adapter + cwd. */
  adapterMcpServers(adapterId: string, opts?: { cwd?: string }): Promise<McpServerStatus[]>;
  delete(id: string): Promise<void>;
  /** Drop the conversation back to just before `turnId`. Gated by `capabilities.rollback`. */
  rollback(id: string, turnId: string): Promise<void>;
  /** Adopt a session the harness already has as a new session here. */
  importNative(
    adapterId: string,
    nativeId: string,
    init: Pick<CreateSession, 'cwd' | 'title' | 'model' | 'permissionMode' | 'mcpServers' | 'onNoAnswer'>,
  ): Session;
  /** Sessions the harness already has. Gated by `session.importable`. */
  listNative(adapterId: string, opts?: { cwd?: string }): Promise<NativeSessionInfo[]>;
  /** The harness's own transcript for a session, newest page first. */
  nativeHistory(id: string, opts?: { cursor?: string; limit?: number }): Promise<NativeHistoryPage>;
  /** Trade the whole event log of one session, for `RunResult`. */
  agentEvents(id: string): DirijenEvent[];
  /** Called once at startup: nothing from a previous process is still true. */
  recover(): Promise<void>;
  /** Settle a `blocked` session back to `idle` once its `turn-ending` attention settles. */
  settleTurnEnding(sessionId: string): void;
  /**
   * Release every live harness handle belonging to one adapter.
   *
   * Used when an adapter is hot-replaced, disabled or removed: an open handle is
   * still driving the PREVIOUS configuration (binary, argv, env), so keeping it
   * would make the next turn run the old wrapper while the registry advertises
   * the new one. `force` also unwinds running turns; without it an in-flight turn
   * is left alone until it settles.
   */
  detachAdapter(adapterId: string, opts?: { force?: boolean }): Promise<void>;
  /** Forget the cached model catalogue for one adapter (hot-replace / unregister). */
  invalidateModels(adapterId: string): void;
  dispose(): Promise<void>;
}

/** `null`, empty or blank means "clear it"; anything else is the trimmed value. */
const normalise = (value: string | null): string | null =>
  value === null || value.trim() === '' ? null : value.trim();

/** Most recently updated first. */
const byRecency = (a: Session, b: Session): number => b.updatedAt - a.updatedAt;

function matches(session: Session, filter: SessionFilter): boolean {
  if (filter.adapterId && session.adapterId !== filter.adapterId) return false;
  if (filter.parentSessionId !== undefined && session.parentSessionId !== filter.parentSessionId) {
    return false;
  }
  if (filter.state) {
    const states = Array.isArray(filter.state) ? filter.state : [filter.state];
    if (!states.includes(session.state)) return false;
  }
  if (filter.needingAttention && session.state !== 'blocked' && session.pendingAttention.length === 0) {
    return false;
  }
  return true;
}

/** A configuration value must match its option: a choice, a flag, or text. */
function assertConfigValue(option: ConfigOption, value: string | boolean): void {
  switch (option.type) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new DirijenError('INVALID_STATE', `'${option.id}' takes true or false`);
      }
      return;
    case 'text':
      if (typeof value !== 'string') {
        throw new DirijenError('INVALID_STATE', `'${option.id}' takes text`);
      }
      return;
    case 'select': {
      const choices = option.choices ?? [];
      if (typeof value !== 'string' || !choices.some((choice) => choice.value === value)) {
        const offered = choices.map((choice) => choice.value).join(', ');
        throw new DirijenError(
          'INVALID_STATE',
          `'${value}' is not a choice for '${option.id}'`,
          `Choices: ${offered}.`,
        );
      }
      return;
    }
    default: {
      const unhandled: never = option.type;
      throw new DirijenError('INVALID_STATE', `unsupported config option type '${String(unhandled)}'`);
    }
  }
}

type CapabilityGate =
  | { kind: 'capability'; flag: GatingCapability; feature: string }
  | { kind: 'declared'; flag: DeclaredCapability; feature: string };

export function createSessions(opts: SessionsOptions): Sessions {
  const { ctx, store, bus, router, registry, policy } = opts;
  const now = (): number => ctx.clock.now();

  const lifecycle = createLifecycle({ ctx, store, bus, strict: opts.strict });
  const models = createModelCatalog({ ctx, registry, env: opts.env });
  const factory = createSessionFactory({
    store,
    bus,
    policy,
    defaultOnNoAnswer: opts.defaultOnNoAnswer,
    now,
  });
  const reduce = createEventReducer({ bus, lifecycle, models });
  const queue = createPromptQueue(bus);
  const turns = createTurnRunner({
    ctx,
    bus,
    router,
    lifecycle,
    reduce,
    interactive: opts.interactive,
    defaultTimeoutMs: opts.defaultTimeoutMs,
    env: opts.env,
    interruptGraceMs: opts.interruptGraceMs,
    onSettled: (sessionId) =>
      queue.drain(sessionId, (text, promptOpts) => sessions.prompt(sessionId, text, promptOpts)),
  });

  /** Load a session and its adapter, optionally enforcing a capability gate. */
  const resolve = (id: string, gate?: CapabilityGate): { session: Session; adapter: AgentAdapter } => {
    const session = lifecycle.require(id);
    const adapter = registry.get(session.adapterId);
    if (gate?.kind === 'capability') requireCapability(adapter, gate.flag, gate.feature);
    if (gate?.kind === 'declared') requireDeclared(adapter, gate.flag, gate.feature);
    return { session, adapter };
  };

  /** Shared flow for changing a persistent session setting (`model` or `permissionMode`). */
  const updateSetting = async (input: {
    id: string;
    rawValue: string | null;
    gate?: CapabilityGate;
    field: 'model' | 'permissionMode';
    /** What the harness reported on an EARLIER turn about this same setting. */
    reportedField: 'activeModel' | 'modeCurrent';
    /** Telemetry derived from the old setting, also invalidated by the change. */
    clearUsageFields?: readonly (keyof NonNullable<Session['usage']>)[];
    liveField: LiveHandleField;
    validate: (adapter: AgentAdapter, session: Session, value: string) => Promise<void> | void;
    publish: (sessionId: string, next: string | null) => void;
  }): Promise<Session> => {
    const { session, adapter } = resolve(input.id, input.gate);
    const next = normalise(input.rawValue);
    if (next !== null) await input.validate(adapter, session, next);
    if ((session[input.field] ?? null) !== next) {
      if (next !== null) await turns.applyLive(session.id, input.liveField, next);
      if (next === null) delete session[input.field];
      else session[input.field] = next;
    }
    // The report describes the turn that produced it. Once the selection changes
    // it is a claim about the OLD setting, so it must not be shown as active
    // until the harness reports again — even if the new value equals the old
    // selection, and even when resetting to the harness default.
    delete session[input.reportedField];
    if (input.clearUsageFields && session.usage !== undefined) {
      for (const field of input.clearUsageFields) delete session.usage[field];
      if (Object.keys(session.usage).length === 0) delete session.usage;
    }
    input.publish(session.id, next);
    lifecycle.touch(session);
    return session;
  };

  /** Clear a session's outstanding questions; the process that raised them is gone. */
  const expirePending = (session: Session, reason: string): void => {
    router.expireSession(session.id, reason);
    session.pendingAttention = [];
  };

  /** Seed `session.usage.contextWindow` from the adapter's model catalogue when known. */
  const seedModelContextWindow = async (session: Session): Promise<void> => {
    if (session.usage?.contextWindow !== undefined) return;
    const known = await models.list(session.adapterId).catch(() => [] as Model[]);
    if (known.length === 0) return;
    const targetId = session.activeModel ?? session.model;
    const matched = targetId
      ? known.find((m) => m.id === targetId)
      : (known.find((m) => m.default) ?? (known.length === 1 ? known[0] : undefined));
    if (matched?.contextWindow !== undefined && matched.contextWindow > 0) {
      reduce(session, { type: 'usage', contextWindow: matched.contextWindow });
      lifecycle.touch(session);
    }
  };

  /** Publish a new session, once it is stored. Shared by `create` and `importNative`. */
  const register = (session: Session): Session => {
    store.putSession(session);
    bus.publishRuntime(
      {
        type: 'session.created',
        sessionId: session.id,
        adapterId: session.adapterId,
        parentSessionId: session.parentSessionId,
        cwd: session.cwd,
      },
      session.id,
    );
    // No probe here: creating a session must work offline and instantly.
    lifecycle.setState(session, 'idle');
    return session;
  };

  const sessions: Sessions = {
    create(init) {
      const adapter = registry.get(init.adapterId);
      assertLaunchable(adapter, init);
      const onNoAnswer = factory.resolveNoAnswer(adapter, init);
      return register(factory.build(adapter, init, onNoAnswer));
    },

    get: lifecycle.require,

    list: (filter = {}) =>
      store
        .allSessions()
        .filter((session) => matches(session, filter))
        .sort(byRecency),

    async prompt(id, promptInput, promptOpts = {}) {
      const session = lifecycle.require(id);
      const text = typeof promptInput === 'string' ? promptInput : promptInput.text;

      if (turns.isRunning(id) && promptOpts.onBusy === 'queue') {
        if (!text.trim()) throw new DirijenError('INVALID_STATE', 'prompt is empty');
        return queue.enqueue(id, text, promptOpts);
      }
      if (turns.isRunning(id) && promptOpts.onBusy === 'steer') {
        await sessions.steer(id, text);
        const live = turns.current(id);
        if (!live) throw new DirijenError('INVALID_STATE', 'the turn ended before the steer landed');
        return live;
      }

      assertPromptable(session, turns.isRunning(id));

      const adapter = registry.get(session.adapterId);
      if (!text.trim()) throw new DirijenError('INVALID_STATE', 'prompt is empty');
      if (text.includes('\0')) {
        throw new DirijenError(
          'INVALID_STATE',
          'prompt contains a NUL byte',
          'Remove \\0 from the prompt text.',
        );
      }

      if (promptOpts.model) {
        assertSelectable(adapter, promptOpts.model);
        await models.assertKnown(adapter.id, promptOpts.model);
      }
      assertTurnOptions(adapter, promptOpts);

      const started = turns.start(session, adapter, text, promptOpts);
      if (promptOpts.await !== false) return started.run();

      void started.run().catch((error: unknown) => {
        ctx.log.error({ msg: 'turn failed after prompt returned', sessionId: id, error: String(error) });
      });
      return started.turn;
    },

    setModel: (id, model) =>
      updateSetting({
        id,
        rawValue: model,
        field: 'model',
        reportedField: 'activeModel',
        // The window belongs to the model, not the conversation. Keeping the old
        // one after a switch makes the meter report the previous model's capacity.
        clearUsageFields: ['contextWindow'],
        liveField: 'model',
        validate: async (adapter, _session, next) => {
          assertSelectable(adapter, next);
          await models.assertKnown(adapter.id, next);
        },
        publish: (sessionId, next) =>
          bus.publishRuntime({ type: 'session.model', sessionId, model: next }, sessionId),
      }),

    models: (adapterId, modelOpts) => models.list(adapterId, modelOpts?.refresh ?? false),

    setMode: (id, permissionMode) =>
      updateSetting({
        id,
        rawValue: permissionMode,
        gate: { kind: 'capability', flag: 'modes', feature: 'switch autonomy mode' },
        field: 'permissionMode',
        reportedField: 'modeCurrent',
        liveField: 'mode',
        validate: (adapter, session, next) => assertKnownMode(adapter, next, session),
        publish: (sessionId, next) =>
          bus.publishRuntime({ type: 'session.mode', sessionId, permissionMode: next }, sessionId),
      }),

    commands: (id) => lifecycle.require(id).commands,

    fork(id, init = {}) {
      const { session: parent } = resolve(id, {
        kind: 'capability',
        flag: 'fork',
        feature: 'fork a session',
      });
      if (!parent.nativeId) {
        throw new DirijenError(
          'INVALID_STATE',
          `session '${id}' has no native id to fork from`,
          'Run one turn first: a fork branches a conversation that exists.',
        );
      }
      const mcpServers = init.mcpServers ?? parent.mcpServers;
      const child = sessions.create({
        ...init,
        adapterId: parent.adapterId,
        cwd: parent.cwd,
        parentSessionId: parent.id,
        onNoAnswer: init.onNoAnswer ?? parent.onNoAnswer,
        model: init.model ?? parent.model,
        permissionMode: init.permissionMode ?? parent.permissionMode,
        ...(mcpServers ? { mcpServers } : {}),
      });
      child.forkFrom = parent.nativeId;
      lifecycle.touch(child);
      return child;
    },

    async resumeLatest(filter = {}) {
      const newest = store
        .allSessions()
        .filter((session) => matches(session, filter))
        .sort(byRecency)[0];
      if (!newest) {
        throw new DirijenError(
          'SESSION_NOT_FOUND',
          'there is no session to continue',
          'Run a turn first, or pass a filter that matches one.',
        );
      }
      return sessions.resume(newest.id);
    },

    async interrupt(id) {
      lifecycle.require(id);
      turns.abort(id, 'interrupted by consumer');
    },

    async steer(id, text) {
      const { session, adapter } = resolve(id);
      const live = turns.current(id);
      if (!live) {
        throw new DirijenError(
          'INVALID_STATE',
          `session '${id}' has no running turn to steer`,
          'Prompt the session, or use onBusy: "queue" to send it after the running turn.',
        );
      }
      if (!text.trim()) throw new DirijenError('INVALID_STATE', 'steer text is empty');
      const handle = turns.handleOf(id);
      if (handle?.steer) await handle.steer(text);
      else if (adapter.steer) await adapter.steer(session.id, text);
      else {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' does not support steer`,
          'Use onBusy: "queue" to send the prompt after this turn.',
        );
      }
      bus.publishRuntime({ type: 'steer.sent', sessionId: id, turnId: live.id, text }, id);
      lifecycle.touch(session);
    },

    async resume(id) {
      const { session, adapter } = resolve(id);
      if (!adapter.capabilities.resume) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' cannot resume`,
          'capabilities.resume is false; start a new session instead.',
        );
      }
      await turns.closeHandle(id);
      expirePending(session, 'session resumed');
      session.generation += 1;
      lifecycle.setState(session, 'idle');
      lifecycle.touch(session);
      return session;
    },

    async close(id) {
      const session = lifecycle.require(id);
      queue.rejectSession(id, 'session closed');
      turns.abort(id, 'session closed');
      await turns.settled(id);
      await turns.closeHandle(id);
      expirePending(session, 'session closed');
      policy.forgetSession(id);
      lifecycle.setState(session, 'exited');
      bus.publishRuntime({ type: 'session.closed', sessionId: session.id }, session.id);
      store.deleteSession(session.id);
    },

    messages(id, messageOpts = {}) {
      lifecycle.require(id);
      return project(bus.itemsFor(id), messageOpts);
    },

    async compact(id) {
      const { session, adapter } = resolve(id, {
        kind: 'declared',
        flag: 'compact',
        feature: 'compact its context',
      });
      // Collect the outcome as the events are folded. Reading the transcript
      // afterwards could not tell this compaction from the one that ran an hour
      // ago, and a client that asked must be told about ITS request.
      const outcome: CompactionOutcome = { status: 'unknown' };
      await turns.operation(
        session,
        adapter,
        'compact its context',
        (handle) => handle.compact?.(),
        (event) => {
          if (event.type === 'compaction') {
            if (event.status !== 'started') outcome.status = event.status;
            if (event.tokensBefore !== undefined) outcome.tokensBefore = event.tokensBefore;
            if (event.tokensAfter !== undefined) outcome.tokensAfter = event.tokensAfter;
            return;
          }
          // A harness reports WHY it failed as a separate error frame; the reason
          // is the point of the outcome, so it rides along with it.
          if (event.type === 'error' && outcome.message === undefined) outcome.message = event.message;
        },
      );
      // A success has no reason: only a failure carries the harness's message.
      if (outcome.status !== 'failed') delete outcome.message;
      return outcome;
    },

    async rollback(id, turnId) {
      const { session, adapter } = resolve(id, {
        kind: 'declared',
        flag: 'rollback',
        feature: 'roll back a turn',
      });
      const known = bus
        .itemsFor(id)
        .some(
          (item) =>
            item.stream === 'runtime' &&
            item.event.type === 'prompt.submitted' &&
            item.event.turnId === turnId,
        );
      if (!known) {
        throw new DirijenError('INVALID_STATE', `turn '${turnId}' is not in session '${id}'`);
      }
      await turns.rollback(session, adapter, turnId);
      bus.publishRuntime({ type: 'session.rolledBack', sessionId: id, turnId }, id);
      lifecycle.touch(session);
    },

    importNative(adapterId, nativeId, init) {
      const adapter = registry.get(adapterId);
      if (!adapter.listNativeSessions) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapterId}' cannot import sessions`,
          'session.importable is false for this harness.',
        );
      }
      if (!adapter.capabilities.resume) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapterId}' cannot resume, so an imported session could not continue`,
          'capabilities.resume is false.',
        );
      }
      if (!nativeId.trim()) throw new DirijenError('INVALID_STATE', 'native session id is empty');
      const createInit: CreateSession = { ...init, adapterId };
      assertLaunchable(adapter, createInit);
      const onNoAnswer = factory.resolveNoAnswer(adapter, createInit);
      const session = factory.build(adapter, createInit, onNoAnswer);
      session.nativeId = nativeId;
      session.adopted = true;
      return register(session);
    },

    async setConfig(id, optionId, value) {
      const { session, adapter } = resolve(id, {
        kind: 'declared',
        flag: 'config',
        feature: 'change a configuration option',
      });
      const option = (session.configOptions ?? []).find((candidate) => candidate.id === optionId);
      if (!option) {
        throw new DirijenError(
          'INVALID_STATE',
          `session '${id}' has no configuration option '${optionId}'`,
          'Known options come from the `configOptions` the session advertises.',
        );
      }
      assertConfigValue(option, value);
      await turns.setConfig(session, adapter, optionId, value);
      option.current = value;
      bus.publishRuntime({ type: 'session.config', sessionId: id, key: optionId, value }, id);
      lifecycle.touch(session);
      return session;
    },

    async shell(id, command) {
      const { session, adapter } = resolve(id, {
        kind: 'declared',
        flag: 'shell',
        feature: 'run a shell command',
      });
      if (!command.trim()) throw new DirijenError('INVALID_STATE', 'shell command is empty');
      await turns.operation(session, adapter, 'run a shell command', (handle) => handle.shell?.(command));
    },

    async stopTask(id, taskId) {
      resolve(id, { kind: 'declared', flag: 'tasks', feature: 'stop a background task' });
      const handle = turns.handleOf(id);
      if (!handle?.stopTask) {
        throw new DirijenError('INVALID_STATE', `no live session can stop task '${taskId}'`);
      }
      await handle.stopTask(taskId);
    },

    async mcpServers(id, mcpOpts) {
      const { session, adapter } = resolve(id);
      return resolveSessionMcp({
        session,
        adapter,
        handle: turns.handleOf(id),
        env: opts.env,
        bus,
        lifecycle,
        log: ctx.log,
        refresh: mcpOpts?.refresh,
      });
    },

    async prepare(id, prepareOpts = {}) {
      const { session, adapter } = resolve(id);
      await Promise.all([
        session.commands.length === 0 && adapter.listCommands
          ? adapter
              .listCommands({ cwd: session.cwd, env: opts.env })
              .then((commands) => {
                if (commands.length > 0 && session.commands.length === 0) {
                  reduce(session, { type: 'commands', commands });
                }
              })
              .catch((error: unknown) => {
                ctx.log.debug({
                  msg: 'adapter.listCommands failed',
                  adapterId: adapter.id,
                  error: String(error),
                });
              })
          : Promise.resolve(),
        session.mcpStatus === undefined
          ? resolveSessionMcp({
              session,
              adapter,
              handle: turns.handleOf(id),
              env: opts.env,
              bus,
              lifecycle,
              log: ctx.log,
            })
          : Promise.resolve(),
        seedModelContextWindow(session),
      ]);

      if (prepareOpts.warmup) {
        try {
          const events = await turns.prepareHandle(session, adapter);
          for (const event of events) {
            reduce(session, event);
          }
          await seedModelContextWindow(session);
          if (turns.handleOf(id)?.mcpServers) {
            await resolveSessionMcp({
              session,
              adapter,
              handle: turns.handleOf(id),
              env: opts.env,
              bus,
              lifecycle,
              log: ctx.log,
              refresh: true,
            });
          }
        } catch (error) {
          ctx.log.debug({ msg: 'session warmup failed', sessionId: id, error: String(error) });
        }
      }
      return session;
    },

    async adapterCommands(adapterId, cmdOpts = {}) {
      const adapter = registry.get(adapterId);
      if (!adapter.listCommands) return [];
      return adapter.listCommands({ cwd: cmdOpts.cwd, env: opts.env });
    },

    async adapterMcpServers(adapterId, mcpOpts = {}) {
      const adapter = registry.get(adapterId);
      if (!adapter.listMcpServers) return [];
      return adapter.listMcpServers({ cwd: mcpOpts.cwd, env: opts.env });
    },

    async delete(id) {
      await sessions.close(id);
      bus.publishRuntime({ type: 'session.deleted', sessionId: id }, id);
    },

    async nativeHistory(id, pageOpts = {}) {
      const { session, adapter } = resolve(id);
      if (!adapter.readNativeHistory) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' cannot read its own history`,
          'session.history is false for this harness.',
        );
      }
      if (!session.nativeId) return { messages: [] };
      return adapter.readNativeHistory({
        nativeId: session.nativeId,
        cwd: session.cwd,
        ...(pageOpts.cursor === undefined ? {} : { cursor: pageOpts.cursor }),
        ...(pageOpts.limit === undefined ? {} : { limit: pageOpts.limit }),
        env: opts.env,
      });
    },

    async listNative(adapterId, listOpts = {}) {
      const adapter = registry.get(adapterId);
      if (!adapter.listNativeSessions) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapterId}' cannot list its sessions`,
          'session.importable is false for this harness.',
        );
      }
      return adapter.listNativeSessions({ cwd: listOpts.cwd, env: opts.env });
    },

    agentEvents(id) {
      lifecycle.require(id);
      return bus.agentHistory({ sessionId: id });
    },

    async recover() {
      const midTurn: Array<Session['state']> = ['working', 'blocked', 'starting'];
      for (const session of store.allSessions()) {
        expirePending(session, 'runtime restarted');
        if (midTurn.includes(session.state)) {
          session.state = 'unknown';
          session.updatedAt = now();
        }
        store.putSession(session);
      }
    },

    settleTurnEnding(sessionId) {
      const session = store.getSession(sessionId);
      if (!session || turns.isRunning(sessionId)) return;
      if (session.pendingAttention.length === 0 && session.state === 'blocked') {
        lifecycle.settleState(session, 'idle');
      }
    },

    async detachAdapter(adapterId, detachOpts = {}) {
      for (const session of store.allSessions()) {
        if (session.adapterId !== adapterId) continue;
        if (turns.isRunning(session.id)) {
          // A turn in flight owns its process; only a forced detach takes it away.
          if (!detachOpts.force) continue;
          turns.abort(session.id, `adapter '${adapterId}' is being removed`);
          await turns.settled(session.id);
          expirePending(session, `adapter '${adapterId}' is being removed`);
          lifecycle.settleState(session, 'unknown');
        }
        await turns.closeHandle(session.id);
      }
    },

    invalidateModels(adapterId) {
      models.invalidate(adapterId);
    },

    async dispose() {
      queue.rejectAll('runtime closing');
      await turns.abortAll('runtime closing');
      await turns.closeAll();
    },
  };

  return sessions;
}

/**
 * The session manager — a thin facade over the `session/` modules.
 *
 * Pattern notes, since this is the file a reader will open first:
 *   - Facade: `Sessions` is the one public surface; each method validates with
 *     `guards`, writes state through `lifecycle`, and delegates the heavy work.
 *   - It receives an `AgentAdapter` **value** and never imports `adapters/`, so
 *     the port stays one-way (Ports & Adapters).
 *   - Collaborators are built once and injected (`factory`, `reducer`, `turn`,
 *     `models`, `workspaces`), so each is testable without a runtime.
 *   - Attention travels as **values** (`Acceptance`), never exceptions.
 *   - All I/O is `ctx`.
 *
 * A session is owned by the runtime, not the caller: creating one does not tie it
 * to the calling process, which is what lets a UI (and later an orchestrator)
 * drive sessions created elsewhere.
 *
 * A prompt that arrives while a turn is running is refused by default. With
 * `onBusy: 'queue'` it waits its turn in a FIFO queue; with `onBusy: 'steer'` it is
 * sent INTO the running turn. Both are explicit, so a caller never gets one by accident.
 */

import type { Model, NativeHistoryPage, NativeSessionInfo } from '../contract/adapter.ts';
import type {
  CreateSession,
  ForkOptions,
  MessageOpts,
  Prompt,
  PromptOpts,
  Session,
  SessionFilter,
  Turn,
  Workspace,
} from '../contract/api.ts';
import type { Command } from '../contract/commands.ts';
import type { ConfigOption, DirijenEvent } from '../contract/events.ts';
import type { Message } from '../contract/message.ts';
import type { AttentionRouter } from './attention.ts';
import type { Bus } from './bus.ts';
import type { CoreCtx } from './ctx.ts';
import { DirijenError } from './errors.ts';
import { ATTENTION_RANK } from './fsm.ts';
import type { PolicyEngine } from './policy.ts';
import type { Registry } from './registry.ts';
import { createSessionFactory } from './session/factory.ts';
import {
  assertKnownMode,
  assertLaunchable,
  assertPromptable,
  assertSelectable,
  assertTurnOptions,
  requireCapability,
  requireDeclared,
} from './session/guards.ts';
import { createLifecycle } from './session/lifecycle.ts';
import { createModelCatalog } from './session/models.ts';
import { boundedArgv, createEventReducer } from './session/reducer.ts';
import { createTurnRunner } from './session/turn.ts';
import { createWorkspaces } from './session/workspaces.ts';
import type { StatusEmitter } from './status-osc.ts';
import type { Store } from './store.ts';
import { project, toMarkdown } from './transcript.ts';

export interface SessionsOptions {
  ctx: CoreCtx;
  store: Store;
  bus: Bus;
  router: AttentionRouter;
  registry: Registry;
  policy: PolicyEngine;
  status: StatusEmitter;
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
  ensureWorkspace(cwd: string, name?: string): Workspace;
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
  export(id: string, format: 'json' | 'markdown'): string | Message[];
  seen(id: string): Session;
  /** Summarise the session's context. Gated by `capabilities.compact`. */
  compact(id: string): Promise<void>;
  rename(id: string, title: string): Session;
  archive(id: string, archived?: boolean): Session;
  setConfig(id: string, optionId: string, value: string | boolean): Promise<Session>;
  shell(id: string, command: string): Promise<void>;
  stopTask(id: string, taskId: string): Promise<void>;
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
  dispose(): Promise<void>;
}

/** `null`, empty or blank means "clear it"; anything else is the trimmed value. */
const normalise = (value: string | null): string | null =>
  value === null || value.trim() === '' ? null : value.trim();

/** Newest first by attention rank, then recency. */
const byAttention = (a: Session, b: Session): number =>
  ATTENTION_RANK[a.state] - ATTENTION_RANK[b.state] || b.updatedAt - a.updatedAt;

function matches(session: Session, filter: SessionFilter): boolean {
  if (filter.adapterId && session.adapterId !== filter.adapterId) return false;
  if (filter.workspaceId && session.workspaceId !== filter.workspaceId) return false;
  if (filter.parentSessionId !== undefined && session.parentSessionId !== filter.parentSessionId)
    return false;
  if (filter.state) {
    const states = Array.isArray(filter.state) ? filter.state : [filter.state];
    if (!states.includes(session.state)) return false;
  }
  if (filter.needingAttention && session.state !== 'blocked' && session.pendingAttention.length === 0) {
    return false;
  }
  if (filter.archived !== undefined && (session.archived ?? false) !== filter.archived) return false;
  return true;
}

/** A configuration value must match its option: a choice, a flag, or text. */
function assertConfigValue(option: ConfigOption, value: string | boolean): void {
  if (option.type === 'boolean' && typeof value !== 'boolean') {
    throw new DirijenError('INVALID_STATE', `'${option.id}' takes true or false`);
  }
  if (option.type === 'text' && typeof value !== 'string') {
    throw new DirijenError('INVALID_STATE', `'${option.id}' takes text`);
  }
  if (option.type === 'select') {
    const choices = option.choices ?? [];
    if (typeof value !== 'string' || !choices.some((choice) => choice.value === value)) {
      const offered = choices.map((choice) => choice.value).join(', ');
      throw new DirijenError(
        'INVALID_STATE',
        `'${value}' is not a choice for '${option.id}'`,
        `Choices: ${offered}.`,
      );
    }
  }
}

/** A prompt waiting behind a running turn (`onBusy: 'queue'`). */
interface QueuedPrompt {
  text: string;
  opts: PromptOpts;
  resolve(turn: Turn): void;
  reject(error: unknown): void;
}

export function createSessions(opts: SessionsOptions): Sessions {
  const { ctx, store, bus, router, registry, policy } = opts;
  const now = (): number => ctx.clock.now();

  const lifecycle = createLifecycle({ ctx, store, bus, router, status: opts.status, strict: opts.strict });
  const models = createModelCatalog({ ctx, registry, env: opts.env });
  const workspaces = createWorkspaces(store, now);
  const factory = createSessionFactory({ store, policy, defaultOnNoAnswer: opts.defaultOnNoAnswer, now });
  const reduce = createEventReducer({ bus, registry, lifecycle, models });
  const queues = new Map<string, QueuedPrompt[]>();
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
    // A finished turn lets the next queued prompt run, in order.
    onSettled: (sessionId) => drain(sessionId),
  });

  /** Clear a session's outstanding questions; the process that raised them is gone. */
  const expirePending = (session: Session, reason: string): void => {
    router.expireSession(session.id, reason);
    session.pendingAttention = [];
  };

  const rejectQueued = (sessionId: string, reason: string): void => {
    const queue = queues.get(sessionId) ?? [];
    queues.delete(sessionId);
    for (const item of queue) {
      item.reject(new DirijenError('INVALID_STATE', reason, 'The queued prompt was not run.'));
    }
  };

  const enqueue = (sessionId: string, text: string, promptOpts: PromptOpts): Promise<Turn> =>
    new Promise<Turn>((resolve, reject) => {
      const queue = queues.get(sessionId) ?? [];
      queue.push({ text, opts: promptOpts, resolve, reject });
      queues.set(sessionId, queue);
      bus.publishRuntime({ type: 'prompt.queued', sessionId, text, position: queue.length }, sessionId);
    });

  /** Start the next queued prompt, if the session is free. */
  const drain = (sessionId: string): void => {
    const queue = queues.get(sessionId);
    const next = queue?.shift();
    if (!queue || !next) return;
    if (queue.length === 0) queues.delete(sessionId);
    sessions.prompt(sessionId, next.text, { ...next.opts, onBusy: 'reject' }).then(next.resolve, next.reject);
  };

  /** Publish a new session, once it is stored. Shared by `create` and `importNative`. */
  const register = (session: Session): Session => {
    store.putSession(session);
    bus.publishRuntime(
      {
        type: 'session.created',
        sessionId: session.id,
        adapterId: session.adapterId,
        workspaceId: session.workspaceId,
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
    ensureWorkspace: workspaces.ensure,

    create(init) {
      const adapter = registry.get(init.adapterId);
      assertLaunchable(adapter, init);
      const onNoAnswer = factory.resolveNoAnswer(adapter, init);
      const workspace = init.workspaceId ? workspaces.require(init.workspaceId) : workspaces.ensure(init.cwd);
      return register(factory.build(adapter, init, workspace.id, onNoAnswer));
    },

    get: lifecycle.require,

    list: (filter = {}) =>
      store
        .allSessions()
        .filter((session) => matches(session, filter))
        .sort(byAttention),

    async prompt(id, promptInput, promptOpts = {}) {
      const session = lifecycle.require(id);
      const text = typeof promptInput === 'string' ? promptInput : promptInput.text;

      // A turn is already running: the caller chose what happens to this prompt, or it
      // is refused. Checked first, so a queued or steered prompt skips the idle check.
      if (turns.isRunning(id) && promptOpts.onBusy === 'queue') {
        if (!text.trim()) throw new DirijenError('INVALID_STATE', 'prompt is empty');
        return enqueue(id, text, promptOpts);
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
      // A prompt travels in a process argument, and an OS argument cannot hold a NUL.
      // Refuse it here, as a clean error, rather than as a spawn failure after the
      // turn has already been accepted.
      if (text.includes('\0')) {
        throw new DirijenError(
          'INVALID_STATE',
          'prompt contains a NUL byte',
          'Remove \\0 from the prompt text.',
        );
      }

      // Everything is checked BEFORE any state changes, so a bad model or a
      // capability the adapter lacks is a clean refusal, not a half-started turn.
      if (promptOpts.model) {
        assertSelectable(adapter, promptOpts.model);
        await models.assertKnown(adapter.id, promptOpts.model);
      }
      assertTurnOptions(adapter, promptOpts);

      const started = turns.start(session, adapter, text, promptOpts);
      if (promptOpts.await !== false) return started.run();

      // `await: false` hands back a running turn at once. Both paths call the SAME
      // `run`, so there is no second code path to keep in step (ch. 7 §7.2). A
      // failure is already in session state and in the error event; catching it
      // here keeps it from becoming an unhandled rejection.
      void started.run().catch((error: unknown) => {
        ctx.log.error({ msg: 'turn failed after prompt returned', sessionId: id, error: String(error) });
      });
      return started.turn;
    },

    async setModel(id, model) {
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      const next = normalise(model);
      if (next !== null) {
        assertSelectable(adapter, next);
        await models.assertKnown(adapter.id, next);
      }
      if ((session.model ?? null) === next) return session;
      // A refusal from a live harness is the caller's, here and now, not at the next turn.
      if (next !== null) await turns.applyLive(session.id, 'model', next);
      if (next === null) delete session.model;
      else session.model = next;
      bus.publishRuntime({ type: 'session.model', sessionId: session.id, model: next }, session.id);
      lifecycle.touch(session);
      return session;
    },

    models: (adapterId, modelOpts) => models.list(adapterId, modelOpts?.refresh ?? false),

    async setMode(id, permissionMode) {
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      requireCapability(adapter, 'modes', 'switch autonomy mode');
      const next = normalise(permissionMode);
      // Checked BEFORE the write, so a typo is a clean refusal rather than a mode
      // the harness only rejects on the next turn (or silently ignores).
      if (next !== null) assertKnownMode(adapter, next, session);
      if ((session.permissionMode ?? null) === next) return session;
      if (next !== null) await turns.applyLive(session.id, 'mode', next);
      if (next === null) delete session.permissionMode;
      else session.permissionMode = next;
      bus.publishRuntime({ type: 'session.mode', sessionId: session.id, permissionMode: next }, session.id);
      lifecycle.touch(session);
      return session;
    },

    // The catalogue belongs to the HARNESS, learned from the session it opened,
    // so it is read from the session and never invented from the adapter.
    commands: (id) => lifecycle.require(id).commands,

    fork(id, init = {}) {
      const parent = lifecycle.require(id);
      requireCapability(registry.get(parent.adapterId), 'fork', 'fork a session');
      if (!parent.nativeId) {
        throw new DirijenError(
          'INVALID_STATE',
          `session '${id}' has no native id to fork from`,
          'Run one turn first: a fork branches a conversation that exists.',
        );
      }
      const mcpServers = init.mcpServers ?? parent.mcpServers;
      // A branch is the same conversation in the same environment, so everything
      // that shapes how the agent behaves carries over — attention policy, model,
      // mode — unless the caller overrides it. Inheriting the policy also keeps a
      // harness that cannot ask from refusing the fork with POLICY_REQUIRED.
      const child = sessions.create({
        ...init,
        adapterId: parent.adapterId,
        // A fork cannot move: its history refers to the parent's paths and tool
        // state. `ForkOptions` omits both fields to make that impossible to ask for.
        cwd: parent.cwd,
        workspaceId: parent.workspaceId,
        parentSessionId: parent.id,
        onNoAnswer: init.onNoAnswer ?? parent.onNoAnswer,
        model: init.model ?? parent.model,
        permissionMode: init.permissionMode ?? parent.permissionMode,
        ...(mcpServers ? { mcpServers } : {}),
      });
      // Recorded on the CHILD, because it is the child's first turn that forks.
      child.forkFrom = parent.nativeId;
      lifecycle.touch(child);
      return child;
    },

    async resumeLatest(filter = {}) {
      // Recency, not attention order: `list()` sorts what needs a human first,
      // which is right for a badge and wrong for "continue where I left off".
      const newest = sessions.list(filter).sort((a, b) => b.updatedAt - a.updatedAt)[0];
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
      lifecycle.require(id); // an unknown id is an error, not a no-op
      // A user interrupt is not a failure (ch. 9 §9.4). The turn runner asks a live
      // harness to stop its own turn, and only falls back to tearing the process
      // down if the harness does not unwind in time.
      turns.abort(id, 'interrupted by consumer');
    },

    async steer(id, text) {
      const session = lifecycle.require(id);
      const live = turns.current(id);
      if (!live) {
        throw new DirijenError(
          'INVALID_STATE',
          `session '${id}' has no running turn to steer`,
          'Prompt the session, or use onBusy: "queue" to send it after the running turn.',
        );
      }
      if (!text.trim()) throw new DirijenError('INVALID_STATE', 'steer text is empty');
      const adapter = registry.get(session.adapterId);
      // steer is NOT an answer (ch. 9 §9.1). A live handle steers its own session; a
      // process-per-turn adapter has an adapter-level hook, or it cannot steer.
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
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      if (!adapter.capabilities.resume) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' cannot resume`,
          'capabilities.resume is false; start a new session instead.',
        );
      }
      // A resume is a new conversation attachment: any open handle belongs to the
      // old generation, so it is closed and the next turn reopens with resume.
      await turns.closeHandle(id);
      expirePending(session, 'session resumed');
      session.generation += 1;
      session.seen = false;
      lifecycle.setState(session, 'idle');
      lifecycle.touch(session);
      return session;
    },

    async close(id) {
      const session = lifecycle.require(id);
      rejectQueued(id, 'session closed');
      turns.abort(id, 'session closed');
      // Wait for the turn to unwind, which is when its process tree is stopped.
      await turns.settled(id);
      await turns.closeHandle(id);
      expirePending(session, 'session closed');
      // "Allow for this session" ends with the session.
      policy.forgetSession(id);
      lifecycle.setState(session, 'exited');
      bus.publishRuntime({ type: 'session.closed', sessionId: session.id }, session.id);
      store.deleteSession(session.id);
    },

    messages(id, messageOpts = {}) {
      lifecycle.require(id);
      return project(
        bus.items().filter((item) => item.sessionId === id),
        messageOpts,
      );
    },

    export(id, format) {
      const messages = sessions.messages(id);
      return format === 'markdown' ? toMarkdown(messages) : messages;
    },

    seen(id) {
      const session = lifecycle.require(id);
      session.seen = true;
      if (session.state === 'done') lifecycle.setState(session, 'idle');
      bus.publishRuntime({ type: 'session.seen', sessionId: session.id }, session.id);
      lifecycle.touch(session);
      return session;
    },

    async compact(id) {
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      requireDeclared(adapter, 'compact', 'compact its context');
      await turns.operation(session, adapter, 'compact its context', (handle) => handle.compact?.());
    },

    async rollback(id, turnId) {
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      requireDeclared(adapter, 'rollback', 'roll back a turn');
      const known = bus
        .items()
        .some(
          (item) =>
            item.stream === 'runtime' &&
            item.event.type === 'prompt.submitted' &&
            item.event.sessionId === id &&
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
      const workspace = workspaces.ensure(init.cwd);
      const session = factory.build(adapter, createInit, workspace.id, onNoAnswer);
      // An imported session already has its conversation: it resumes, it does not start.
      session.nativeId = nativeId;
      session.adopted = true;
      session.resumeArgv = boundedArgv(adapter.resumeArgv(nativeId));
      return register(session);
    },

    rename(id, title) {
      const session = lifecycle.require(id);
      const next = normalise(title);
      if (next === null) throw new DirijenError('INVALID_STATE', 'a session needs a non-empty title');
      session.title = next;
      // The caller named it, so the harness's own suggestion must not overwrite it later.
      session.titleSource = 'user';
      bus.publishRuntime({ type: 'session.renamed', sessionId: id, title: next }, id);
      lifecycle.touch(session);
      return session;
    },

    archive(id, archived = true) {
      const session = lifecycle.require(id);
      if ((session.archived ?? false) === archived) return session;
      if (archived) session.archived = true;
      else delete session.archived;
      bus.publishRuntime({ type: 'session.archived', sessionId: id, archived }, id);
      lifecycle.touch(session);
      return session;
    },

    async setConfig(id, optionId, value) {
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      requireDeclared(adapter, 'config', 'change a configuration option');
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
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      requireDeclared(adapter, 'shell', 'run a shell command');
      if (!command.trim()) throw new DirijenError('INVALID_STATE', 'shell command is empty');
      await turns.operation(session, adapter, 'run a shell command', (handle) => handle.shell?.(command));
    },

    async stopTask(id, taskId) {
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      requireDeclared(adapter, 'tasks', 'stop a background task');
      const handle = turns.handleOf(id);
      if (!handle?.stopTask) {
        throw new DirijenError('INVALID_STATE', `no live session can stop task '${taskId}'`);
      }
      await handle.stopTask(taskId);
    },

    async delete(id) {
      await sessions.close(id);
      bus.publishRuntime({ type: 'session.deleted', sessionId: id }, id);
    },

    async nativeHistory(id, pageOpts = {}) {
      const session = lifecycle.require(id);
      const adapter = registry.get(session.adapterId);
      if (!adapter.readNativeHistory) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' cannot read its own history`,
          'session.history is false for this harness.',
        );
      }
      // No harness id means the harness has not started a conversation yet: an empty
      // thread is the true answer, not an error.
      if (!session.nativeId || !session.adopted) return { messages: [] };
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
      // Nothing from a previous process is still true (ch. 9 §9.8): pending
      // requests become `expired`, and a session that was mid-turn is `unknown`.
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

    async dispose() {
      for (const id of [...queues.keys()]) rejectQueued(id, 'runtime closing');
      await turns.abortAll('runtime closing');
      await turns.closeAll();
    },
  };

  return sessions;
}

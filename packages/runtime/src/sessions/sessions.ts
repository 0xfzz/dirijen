import type { AgentAdapter, Command, CompactionOutcome, CreateSession, Session } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { resolveViewLimits } from '../config/limits.ts';
import { buildDigest } from '../recall.ts';
import { createRecallRuntime, digestFromView } from '../recall-runtime.ts';
import { DEFAULT_REDACTOR } from '../redact.ts';
import { createTranscriptCompiler } from '../views/compiler.ts';
import { withCompactCommand } from './session/commands.ts';
import { assertConfigValue, byRecency, matches, type SessionsOptions } from './session/config.ts';
import type { Sessions } from './session/contracts.ts';
import { applyThoughtConfigSelection } from './session/effort-projection.ts';
import { createSessionEventJournal } from './session/event-journal.ts';
import { createFacadeHelpers } from './session/facade-helpers.ts';
import { createSessionFactory } from './session/factory.ts';
import { assertLaunchable, requireDeclared } from './session/guards.ts';
import type { SessionLaunchOverride } from './session/handles.ts';
import { createAdapterFacade } from './session/harness-methods.ts';
import { createLifecycle } from './session/lifecycle.ts';
import { resolveSessionMcp } from './session/mcp.ts';
import { createModelCatalog } from './session/models.ts';
import { createNativeLoader } from './session/native-loader.ts';
import { createProjectionCache } from './session/projection-cache.ts';
import { createPromptQueue } from './session/queue.ts';
import { createRecoveryMethods } from './session/recovery.ts';
import { createEventReducer } from './session/reducer.ts';
import { createSkillPreloadTracker, type SkillPreloadTracker } from './session/skill-preload.ts';
import { createTurnRunner } from './session/turn.ts';
import { createSessionTurnMethods } from './session/turn-methods.ts';

export type { SessionsOptions } from './session/config.ts';
export type { Sessions } from './session/contracts.ts';

export function createSessions(opts: SessionsOptions): Sessions {
  const { ctx, store, bus, router, registry, policy } = opts;
  const now = (): number => ctx.clock.now();
  // Per-session launch env/addDirs live only in memory so secrets (leases) never
  // touch core_sessions rows or event payloads.
  const sessionLaunchOverrides = new Map<string, SessionLaunchOverride>();

  const lifecycle = createLifecycle({ ctx, store, bus, strict: opts.strict });
  const models = createModelCatalog({
    ctx,
    registry,
    ...(opts.env !== undefined ? { env: opts.env } : {}),
  });
  const factory = createSessionFactory({
    store,
    bus,
    policy,
    defaultOnNoAnswer: opts.defaultOnNoAnswer,
    now,
  });
  const completeCommands = (session: Session, commands: Command[]): Command[] =>
    withCompactCommand(commands, registry.get(session.adapterId).capabilities.compact);
  const reduce = createEventReducer({ bus, lifecycle, models, completeCommands });

  /** Fill the session's command catalogue, so the `/` menu is ready before the first turn. */
  const prepareCommands = async (session: Session, adapter: AgentAdapter): Promise<void> => {
    if (session.commands.length === 0 && adapter.listCommands) {
      await adapter
        .listCommands({ cwd: session.cwd, ...(opts.env !== undefined ? { env: opts.env } : {}) })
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
        });
    }
    // An empty or older stored catalogue still needs the built-in commands. Not activity,
    // so it must not move the session up the list.
    const complete = completeCommands(session, session.commands);
    if (complete === session.commands) return;
    session.commands = complete;
    store.touchSession(session);
  };
  const journal = createSessionEventJournal({ bus, reduce });
  const queue = createPromptQueue(bus, {
    ...(opts.promptJournal !== undefined ? { journal: opts.promptJournal } : {}),
    isBusy: (sessionId) => turns.isRunning(sessionId),
    warn: (msg) => ctx.log.warn({ msg }),
  });
  const skillPreloader: SkillPreloadTracker = createSkillPreloadTracker({
    ctxFs: ctx.fs,
    ...(opts.sessionSkillPreload !== undefined ? { provider: opts.sessionSkillPreload } : {}),
  });
  const turns = createTurnRunner({
    ctx,
    bus,
    router,
    lifecycle,
    reduce,
    interactive: opts.interactive,
    ...(opts.mediaStore !== undefined ? { mediaStore: opts.mediaStore } : {}),
    ...(opts.mediaLimits !== undefined ? { mediaLimits: opts.mediaLimits } : {}),
    ...(opts.transcriptLimits !== undefined ? { transcriptLimits: opts.transcriptLimits } : {}),
    ...(opts.defaultTimeoutMs !== undefined ? { defaultTimeoutMs: opts.defaultTimeoutMs } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.sessionMcpServers !== undefined ? { sessionMcpServers: opts.sessionMcpServers } : {}),
    ...(opts.agentGate !== undefined ? { agentGate: opts.agentGate } : {}),
    onCompactionCompleted: (sessionId) => skillPreloader.reset(sessionId),
    launchOverrides: (sessionId, session) => {
      const providerOverride = opts.launchOverrides?.(sessionId, session);
      const sessionOverride = sessionLaunchOverrides.get(sessionId);
      const env: Record<string, string> = {
        DIRIJEN_SESSION_ID: sessionId,
        ...(providerOverride?.env ?? {}),
        ...(sessionOverride?.env ?? {}),
      };
      const addDirs =
        providerOverride?.addDirs !== undefined || sessionOverride?.addDirs !== undefined
          ? [...(providerOverride?.addDirs ?? []), ...(sessionOverride?.addDirs ?? [])]
          : undefined;
      return {
        env,
        ...(addDirs !== undefined ? { addDirs } : {}),
      };
    },
    ...(opts.interruptGraceMs !== undefined ? { interruptGraceMs: opts.interruptGraceMs } : {}),
    ...(opts.maxOpenHandles !== undefined ? { maxOpenHandles: opts.maxOpenHandles } : {}),
    ...(opts.idleHandleTtlMs !== undefined ? { idleHandleTtlMs: opts.idleHandleTtlMs } : {}),
    ...(opts.restoredTurnSequence !== undefined ? { restoredTurnSequence: opts.restoredTurnSequence } : {}),
    onSettled: (sessionId) =>
      queue.drain(sessionId, (text, promptOpts, queued) =>
        turnMethods.promptQueued(sessionId, text, promptOpts, queued),
      ),
  });

  const projectionCache = createProjectionCache(bus, {
    ...(opts.transcriptLimits?.maxCachedProjectors !== undefined
      ? { maxEntries: opts.transcriptLimits.maxCachedProjectors }
      : {}),
  });
  const projectedMessages = projectionCache.projectedMessages;

  const loadNativeMessages = createNativeLoader({
    ctx,
    registry,
    ...(opts.stateDir !== undefined ? { stateDir: opts.stateDir } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.recallPolicy?.nativeHistoryMaxPages !== undefined
      ? { nativeHistoryMaxPages: opts.recallPolicy.nativeHistoryMaxPages }
      : {}),
    ...(opts.recallPolicy?.nativeHistoryPageLimit !== undefined
      ? { nativeHistoryPageLimit: opts.recallPolicy.nativeHistoryPageLimit }
      : {}),
  });

  const redactor = opts.redactor ?? DEFAULT_REDACTOR;
  const viewLimits = resolveViewLimits(opts.viewLimits);
  const viewCompiler = createTranscriptCompiler({ redactor, maxEntries: viewLimits.compiledCacheEntries });
  const recallRuntime = createRecallRuntime(
    {
      listSessions: () => store.allSessions(),
      getSession: (id) => store.getSession(id),
      searchStore: (query) => store.search(query),
      hasIndexedText: (id) => store.hasIndexedText?.(id) ?? false,
      projectedMessages: (id) => projectedMessages(id, {}),
      headSeq: (id) => bus.lastSeqFor(id),
      loadNative: loadNativeMessages,
      now,
      compiler: viewCompiler,
      redactor,
      ...(opts.recallPolicy !== undefined ? { recallPolicy: opts.recallPolicy } : {}),
      ...(opts.viewLimits !== undefined ? { viewLimits: opts.viewLimits } : {}),
      ...(opts.transcriptLimits !== undefined ? { transcriptLimits: opts.transcriptLimits } : {}),
      ...(opts.recallProviders !== undefined ? { providers: opts.recallProviders } : {}),
      ...(opts.recallRankers !== undefined ? { rankers: opts.recallRankers } : {}),
    },
    opts.recall,
  );

  const { hasRunningTask, resolve, updateSetting, expirePending, seedModelContextWindow, register } =
    createFacadeHelpers({
      store,
      bus,
      router,
      lifecycle,
      registry,
      models,
      journal,
      turns,
      projectedMessages,
    });

  const adapterFacade = createAdapterFacade({
    registry,
    resolve,
    ...(opts.env !== undefined ? { env: opts.env } : {}),
  });

  const resolveSessionMcpFor = (
    session: Parameters<typeof resolveSessionMcp>[0]['session'],
    adapter: Parameters<typeof resolveSessionMcp>[0]['adapter'],
    refresh?: boolean,
  ): Promise<import('@dirijen/protocol').McpServerStatus[]> =>
    resolveSessionMcp({
      session,
      adapter,
      handle: turns.handleOf(session.id),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      ...(opts.sessionMcpServers !== undefined
        ? { hostMcpServers: opts.sessionMcpServers(session, adapter) }
        : {}),
      bus,
      lifecycle,
      log: ctx.log,
      ...(refresh !== undefined ? { refresh } : {}),
    });

  /**
   * Publish warm-up facts on the bus and fold them with a stamped lastSeq so
   * every open client learns commands, effort levels and the window without a
   * turn. A no-op warm-up must not bump `updatedAt`: that would reorder every
   * client's sidebar for nothing.
   */
  const warmUpSession = async (session: Session, adapter: AgentAdapter): Promise<void> => {
    const events = await turns.prepareHandle(session, adapter);
    for (const event of events) {
      journal.publishAgent({ session, adapterId: adapter.id, event });
    }
    await seedModelContextWindow(session);
    if (turns.handleOf(session.id)?.mcpServers) {
      await resolveSessionMcpFor(session, adapter, true);
    }
    if (events.length > 0) lifecycle.touch(session);
  };

  const turnMethods = createSessionTurnMethods({
    lifecycle,
    models,
    queue,
    turns,
    recallRuntime,
    ctx,
    store,
    bus,
    registry,
    getSessions: () => sessions,
    updateSetting,
    resolve,
    seedModelContextWindow,
    skillPreloader,
    ...(opts.agentGate !== undefined ? { agentGate: opts.agentGate } : {}),
    log: ctx.log,
  });
  const { promptQueued: _promptQueued, ...sessionTurnMethods } = turnMethods;

  const sessionRecovery = createRecoveryMethods({
    store,
    now,
    expirePending,
    turns,
    projectedMessages,
    bus,
    lifecycle,
    reduce,
  });

  const sessions: Sessions = {
    create(init) {
      const adapter = registry.get(init.adapterId);
      assertLaunchable(adapter, init);
      const onNoAnswer = factory.resolveNoAnswer(adapter, init);
      const session = factory.build(adapter, init, onNoAnswer);
      if (init.env !== undefined || init.addDirs !== undefined) {
        sessionLaunchOverrides.set(session.id, {
          ...(init.env !== undefined ? { env: { ...init.env } } : {}),
          ...(init.addDirs !== undefined ? { addDirs: [...init.addDirs] } : {}),
        });
      }
      return register(session);
    },

    get: lifecycle.require,
    ...adapterFacade,

    list: (filter = {}) =>
      store
        .allSessions()
        .filter((session) => matches(session, filter))
        .sort(byRecency),

    ...sessionTurnMethods,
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
      sessionLaunchOverrides.delete(session.id);
      queue.rejectSession(id, 'session closed');
      turns.abort(id, 'session closed');
      await turns.settled(id);
      await turns.closeHandle(id);
      expirePending(session, 'session closed');
      policy.forgetSession(id);
      lifecycle.setState(session, 'exited');
      opts.onSessionClosed?.(session.id);
      bus.publishRuntime({ type: 'session.closed', sessionId: session.id }, session.id);
      projectionCache.delete(session.id);
      skillPreloader.reset(session.id);
      recallRuntime.resetSessionInjection(session.id);
      viewCompiler.invalidate(session.id);
      store.deleteSession(session.id);
    },

    messages(id, messageOpts = {}) {
      const session = lifecycle.require(id);
      const projected = projectedMessages(id, messageOpts);
      const normalize = registry.has(session.adapterId)
        ? registry.get(session.adapterId).normalizeToolBlock
        : undefined;
      if (!normalize) return projected;
      return projected.map((message) => {
        let changed = false;
        const blocks = message.blocks.map((block) => {
          if (block.type !== 'tool_call') return block;
          const nextActivity = normalize(block);
          if (nextActivity === undefined) return block;
          changed = true;
          return { ...block, activity: nextActivity };
        });
        return changed ? { ...message, blocks } : message;
      });
    },

    search: (query) => recallRuntime.search(query),

    async recall(id, digestOpts = {}) {
      const session = lifecycle.require(id);
      const useView =
        digestOpts.view !== undefined ||
        digestOpts.grep !== undefined ||
        digestOpts.lines !== undefined ||
        digestOpts.maxTokens !== undefined;
      if (useView) {
        const view = await recallRuntime.viewFor(session, {
          view:
            digestOpts.view ??
            (digestOpts.grep !== undefined || digestOpts.query !== undefined ? 'adaptive' : 'brief'),
          ...(digestOpts.query !== undefined ? { query: digestOpts.query } : {}),
          ...(digestOpts.grep !== undefined ? { grep: digestOpts.grep } : {}),
          ...(digestOpts.lines !== undefined ? { lines: digestOpts.lines } : {}),
          ...(digestOpts.maxTokens !== undefined ? { maxTokens: digestOpts.maxTokens } : {}),
        });
        const built = digestFromView(session, view, digestOpts);
        return {
          sessionId: session.id,
          ...(session.title !== undefined ? { title: session.title } : {}),
          adapterId: session.adapterId,
          cwd: session.cwd,
          updatedAt: session.updatedAt,
          ...built,
        };
      }
      const messages = projectedMessages(id, {});
      if (messages.length === 0 && session.nativeId !== null) {
        const view = await recallRuntime.viewFor(session, {
          view: 'brief',
          ...(digestOpts.maxChars !== undefined
            ? { maxTokens: Math.max(80, Math.floor(digestOpts.maxChars / 4)) }
            : {}),
        });
        const built = digestFromView(session, view, digestOpts);
        return {
          sessionId: session.id,
          ...(session.title !== undefined ? { title: session.title } : {}),
          adapterId: session.adapterId,
          cwd: session.cwd,
          updatedAt: session.updatedAt,
          ...built,
        };
      }
      const digest = buildDigest(session, messages, digestOpts);
      const redacted = redactor.redact(digest.markdown);
      return {
        ...digest,
        markdown: redacted.text,
        chars: redacted.text.length,
        redactionCount: redacted.count,
        projectionHeadSeq: bus.lastSeqFor(id),
      };
    },

    async view(id, viewOpts = {}) {
      const session = lifecycle.require(id);
      return recallRuntime.viewFor(session, viewOpts);
    },

    async resolvePointer(pointer, resolveOpts = {}) {
      return recallRuntime.resolvePointer(pointer, resolveOpts);
    },

    async recallPreview(id, previewOpts = {}) {
      const session = lifecycle.require(id);
      return recallRuntime.preview(session, previewOpts);
    },

    recallStats: () => store.recallStats(),

    rebuildRecallIndex: () => store.rebuildSearchIndex(),

    snapshot(id, messageOpts = {}) {
      lifecycle.require(id);
      const headSeq = bus.lastSeqFor(id);
      // `session.created` is the first retained event of a session. If it has
      // aged out while newer events remain, the bounded ring discarded the
      // session's beginning and the projection is only a tail.
      const truncated =
        headSeq > 0 && bus.history({ sessionId: id, types: ['session.created'] }).length === 0;
      return {
        messages: projectedMessages(id, messageOpts),
        headSeq,
        ...(truncated ? { truncated: true as const } : {}),
      };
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
      if (outcome.status === 'completed') skillPreloader.reset(id);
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
      // The thought option IS the effort selection in the harness's
      // vocabulary: setting it generically moves the first-class fields via
      // the one effort mapping, or the next turn would run at the old level.
      if (option.category === 'thought' && typeof value === 'string') {
        applyThoughtConfigSelection(session, value, optionId);
        bus.publishRuntime({ type: 'session.effort', sessionId: id, effort: value }, id);
      }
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
      const { session, adapter } = resolve(id);
      const handle = turns.handleOf(id);
      if (handle?.stopTask) {
        // A real stop goes through the harness, so the declaration still gates it.
        requireDeclared(adapter, 'tasks', 'stop a background task');
        await handle.stopTask(taskId);
        return;
      }
      // No live handle can stop it. If the transcript still shows the task
      // running and no turn is in flight, the finish was lost (hard interrupt,
      // crash, dead process) — reconcile the transcript locally instead of
      // refusing forever: the block is closed as cancelled, with a notice
      // saying why. This is transcript hygiene core owns, like `recover()`,
      // not a harness capability, so it is not gated on `capabilities.tasks`.
      // Anything else (no such running task, or a turn still running that
      // could deliver the finish) keeps the refusals below.
      if (!turns.isRunning(id) && hasRunningTask(id, taskId)) {
        journal.publishAgent({
          session,
          adapterId: adapter.id,
          event: { type: 'task.finished', taskId, status: 'cancelled' },
        });
        journal.publishAgent({
          session,
          adapterId: adapter.id,
          event: {
            type: 'notice',
            level: 'warning',
            message: `background task '${taskId}' marked cancelled — no live session could stop it`,
          },
        });
        store.putSession(session);
        return;
      }
      requireDeclared(adapter, 'tasks', 'stop a background task');
      throw new DirijenError('INVALID_STATE', `no live session can stop task '${taskId}'`);
    },

    async mcpServers(id, mcpOpts) {
      const { session, adapter } = resolve(id);
      return resolveSessionMcpFor(session, adapter, mcpOpts?.refresh);
    },

    async prepare(id, prepareOpts = {}) {
      const { session, adapter } = resolve(id);
      await Promise.all([
        prepareCommands(session, adapter),
        session.mcpStatus === undefined ? resolveSessionMcpFor(session, adapter) : Promise.resolve(),
        seedModelContextWindow(session),
      ]);

      if (prepareOpts.warmup) {
        try {
          await warmUpSession(session, adapter);
        } catch (error) {
          ctx.log.debug({ msg: 'session warmup failed', sessionId: id, error: String(error) });
        }
      }
      return session;
    },

    async delete(id) {
      await sessions.close(id);
      bus.publishRuntime({ type: 'session.deleted', sessionId: id }, id);
    },

    agentEvents(id) {
      lifecycle.require(id);
      return bus.agentHistory({ sessionId: id });
    },

    async recover() {
      await sessionRecovery.recover();
      queue.recover((sessionId) => store.getSession(sessionId) !== undefined);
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
      projectionCache.clear();
      skillPreloader.clear();
      recallRuntime.clearInjection();
      viewCompiler.invalidate();
      queue.rejectAll('runtime closing');
      await turns.abortAll('runtime closing');
      await turns.closeAll();
    },
  };

  return sessions;
}

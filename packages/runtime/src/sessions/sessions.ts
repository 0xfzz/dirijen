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

import { join } from 'node:path';
import type {
  AdapterCtx,
  AgentAdapter,
  AgentEvent,
  Command,
  CompactionOutcome,
  ConfigOption,
  CreateSession,
  DirijenEvent,
  ForkOptions,
  IntegrationInspectOptions,
  IntegrationInstallOptions,
  IntegrationStatus,
  McpServerStatus,
  Message,
  MessageOpts,
  Model,
  NativeHistoryPage,
  NativeSessionInfo,
  PointerResolution,
  Prompt,
  PromptOpts,
  RecallConfig,
  RecallPreview,
  RecallScope,
  RecallStats,
  Session,
  SessionDigest,
  SessionDigestOpts,
  SessionFilter,
  SessionSearchHit,
  SessionSearchQuery,
  SessionView,
  SessionViewOptions,
  StreamItem,
  Turn,
  ViewPointer,
} from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import type { AttentionRouter } from '../attention.ts';
import type { Bus } from '../bus.ts';
import { MAX_CACHED_PROJECTORS } from '../defaults.ts';
import type { PolicyEngine } from '../policy.ts';
import { buildDigest } from '../recall.ts';
import { createRecallRuntime, digestFromView } from '../recall-runtime.ts';
import { redactSecrets } from '../redact.ts';
import type { Registry } from '../registry.ts';
import type { Store } from '../store.ts';
import { createProjector, type Projector, project } from '../transcript.ts';
import { invalidateCompiledViews } from '../views/compiler.ts';
import { createSessionFactory } from './session/factory.ts';
import {
  assertKnownEffort,
  assertKnownMode,
  assertLaunchable,
  assertPromptable,
  assertSelectable,
  assertTurnOptions,
  type DeclaredCapability,
  type GatingCapability,
  knownEfforts,
  requireCapability,
  requireDeclared,
} from './session/guards.ts';
import type { LiveHandleField, SessionLaunchOverride } from './session/handles.ts';
import { createLifecycle } from './session/lifecycle.ts';
import { resolveSessionMcp } from './session/mcp.ts';
import { createModelCatalog } from './session/models.ts';
import { createPromptQueue } from './session/queue.ts';
import { createEventReducer } from './session/reducer.ts';
import { createTurnRunner } from './session/turn.ts';

export interface SessionsOptions {
  ctx: AdapterCtx;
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
  /** Maximum simultaneously open long-lived handles before LRU eviction. */
  maxOpenHandles?: number;
  /** Idle lifetime of an open long-lived handle before it is swept, in ms. */
  idleHandleTtlMs?: number;
  /** State root for private recall artifacts / native transcript reads. */
  stateDir?: string;
  /** Default automatic-recall configuration. */
  recall?: RecallConfig;
  /** Optional plugin recall provider/ranker hooks. */
  recallProviders?: import('@dirijen/protocol').RecallProvider[];
  recallRankers?: import('@dirijen/protocol').RecallRanker[];
  /** Optional dynamic memory-only launch env/addDirs resolver per session. */
  launchOverrides?: (sessionId: string) => SessionLaunchOverride | undefined;
}

export interface Sessions {
  create(init: CreateSession): Session;
  get(id: string): Session;
  list(filter?: SessionFilter): Session[];
  prompt(id: string, prompt: Prompt | string, opts?: PromptOpts): Promise<Turn>;
  setModel(id: string, model: string | null): Promise<Session>;
  /** Change the autonomy mode for FUTURE turns. Gated by `capabilities.modes`. */
  setMode(id: string, permissionMode: string | null): Promise<Session>;
  /** Change the thinking/effort level for FUTURE turns. Gated by `capabilities.effort`. */
  setEffort(id: string, effort: string | null): Promise<Session>;
  /** The command catalogue this session's harness advertised. */
  commands(id: string): Command[];
  /** Branch a session into a new one. Gated by `capabilities.fork`. */
  fork(id: string, init?: ForkOptions): Session;
  /** Resume the most recently updated session matching `filter`. */
  resumeLatest(filter?: SessionFilter): Promise<Session>;
  /** Cached model list for an adapter; see `adapters.models()`. */
  models(adapterId: string, opts?: { refresh?: boolean }): Promise<Model[]>;
  interrupt(id: string): Promise<void>;
  steer(
    id: string,
    text: string,
    opts?: Pick<PromptOpts, 'clientRequestId' | 'context' | 'referencedContext' | 'recall'>,
  ): Promise<void>;
  resume(id: string): Promise<Session>;
  close(id: string): Promise<void>;
  messages(id: string, opts?: MessageOpts): Message[];
  /** Keyword or safe-regex search over every session. */
  search(query: SessionSearchQuery): Promise<SessionSearchHit[]>;
  /** A compact digest of one session, selected per `opts`. */
  recall(id: string, opts?: SessionDigestOpts): Promise<SessionDigest>;
  /** Compile a VCC-style view with stable full-view pointers. */
  view(id: string, opts?: SessionViewOptions): Promise<SessionView>;
  /** Resolve a full-view pointer (stale projection versions are marked). */
  resolvePointer(
    pointer: ViewPointer,
    opts?: { maxTokens?: number; contextLines?: number },
  ): Promise<PointerResolution>;
  /** Preview auto-recall candidates for a draft query without injecting. */
  recallPreview(
    id: string,
    opts?: SessionViewOptions & {
      maxSessions?: number;
      maxTokens?: number;
      scope?: RecallScope;
    },
  ): Promise<RecallPreview>;
  /** Local recall index diagnostics. */
  recallStats(): RecallStats;
  /** Rebuild the derived recall/search index. */
  rebuildRecallIndex(): RecallStats;
  /** Messages and the newest retained sequence for one session, in one read. */
  snapshot(id: string, opts?: MessageOpts): { messages: Message[]; headSeq: number };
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
  /** Inspect host-supplied skills/MCP servers for an adapter. */
  inspectIntegrations(adapterId: string, opts: IntegrationInspectOptions): Promise<IntegrationStatus[]>;
  /** Persist one host integration for an adapter. */
  installIntegration(adapterId: string, opts: IntegrationInstallOptions): Promise<IntegrationStatus>;
  delete(id: string): Promise<void>;
  /** Drop the conversation back to just before `turnId`. Gated by `capabilities.rollback`. */
  rollback(id: string, turnId: string): Promise<void>;
  /** Adopt a session the harness already has as a new session here. */
  importNative(
    adapterId: string,
    nativeId: string,
    init: Pick<
      CreateSession,
      'cwd' | 'title' | 'model' | 'permissionMode' | 'effort' | 'mcpServers' | 'onNoAnswer'
    >,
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
      if (typeof value !== 'boolean')
        throw new DirijenError('INVALID_STATE', `'${option.id}' takes true or false`);
      return;
    case 'text':
      if (typeof value !== 'string') throw new DirijenError('INVALID_STATE', `'${option.id}' takes text`);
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
  const reduce = createEventReducer({ bus, lifecycle, models });
  const queue = createPromptQueue(bus);
  const turns = createTurnRunner({
    ctx,
    bus,
    router,
    lifecycle,
    reduce,
    interactive: opts.interactive,
    ...(opts.defaultTimeoutMs !== undefined ? { defaultTimeoutMs: opts.defaultTimeoutMs } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    launchOverrides: (sessionId) => {
      const providerOverride = opts.launchOverrides?.(sessionId);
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
    onSettled: (sessionId) =>
      queue.drain(sessionId, (text, promptOpts) => sessions.prompt(sessionId, text, promptOpts)),
  });

  /**
   * Incremental transcript cache: one projector per session, advanced only by
   * the items newer than what it has already applied. Reads with
   * `afterSeq`/`beforeSeq` filter items *before* applying them, which a cached
   * projector cannot reproduce, so those stay on the cold `project()` path.
   * `roles`/`limit` are post-projection selections and ride the cache.
   */
  interface CachedProjector {
    projector: Projector;
    /** `seq` of the oldest retained item when the projector was (re)built. */
    firstSeq: number;
  }

  const projectorCache = new Map<string, CachedProjector>();

  const rememberProjector = (id: string, entry: CachedProjector): CachedProjector => {
    // Re-insert so Map iteration order is least- to most-recently used.
    projectorCache.delete(id);
    projectorCache.set(id, entry);
    while (projectorCache.size > MAX_CACHED_PROJECTORS) {
      const oldest = projectorCache.keys().next().value;
      if (oldest === undefined) break;
      projectorCache.delete(oldest);
    }
    return entry;
  };

  const coldProjector = (id: string, items: readonly StreamItem[]): CachedProjector => {
    const projector = createProjector();
    for (const item of items) projector.apply(item);
    return rememberProjector(id, { projector, firstSeq: items[0]?.seq ?? 0 });
  };

  /** First index in a `seq`-ordered list whose `seq` is strictly greater than `seq`. */
  const firstIndexAfterSeq = (items: readonly StreamItem[], seq: number): number => {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((items[mid]?.seq ?? 0) <= seq) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const projectedMessages = (id: string, messageOpts: MessageOpts): Message[] => {
    const items = bus.itemsFor(id);
    if (messageOpts.afterSeq !== undefined || messageOpts.beforeSeq !== undefined) {
      return project(items, messageOpts);
    }
    const cached = projectorCache.get(id);
    if (!cached) {
      return coldProjector(id, items).projector.messages(messageOpts);
    }
    const firstSeq = items[0]?.seq;
    const tailSeq = items.at(-1)?.seq;
    // The retained window moved under the cache (head evicted — or the bucket
    // emptied entirely, or rewound past what the projector applied): rebuild.
    if (firstSeq === undefined || firstSeq !== cached.firstSeq || (tailSeq ?? 0) < cached.projector.lastSeq) {
      return coldProjector(id, items).projector.messages(messageOpts);
    }
    // Advance only past the cached point; move the entry to most-recently-used.
    projectorCache.delete(id);
    projectorCache.set(id, cached);
    for (let i = firstIndexAfterSeq(items, cached.projector.lastSeq); i < items.length; i += 1) {
      const item = items[i];
      if (item) cached.projector.apply(item);
    }
    return cached.projector.messages(messageOpts);
  };

  /** Load native transcript pages (chronological) when a session can supply them. */
  const loadNativeMessages = async (session: Session): Promise<Message[] | undefined> => {
    if (!session.nativeId) return undefined;
    let adapter: AgentAdapter;
    try {
      adapter = registry.get(session.adapterId);
    } catch {
      return undefined;
    }
    if (!adapter.readNativeHistory) return undefined;
    const artifactDir = opts.stateDir !== undefined ? join(opts.stateDir, 'recall-artifacts') : undefined;
    try {
      const all: Message[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const result = await adapter.readNativeHistory({
          nativeId: session.nativeId,
          cwd: session.cwd,
          ...(opts.env !== undefined ? { env: opts.env } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
          limit: 200,
          ...(artifactDir !== undefined ? { artifactDir } : {}),
        });
        all.unshift(...result.messages);
        if (result.nextCursor === undefined || result.nextCursor === cursor) break;
        cursor = result.nextCursor;
      }
      return all.length > 0 ? all : undefined;
    } catch (error) {
      ctx.log.debug({
        msg: 'native transcript read for recall failed',
        sessionId: session.id,
        error: String(error),
      });
      return undefined;
    }
  };

  const recallRuntime = createRecallRuntime(
    {
      listSessions: () => store.allSessions(),
      getSession: (id) => store.getSession(id),
      searchStore: (query) => store.search(query),
      projectedMessages: (id) => projectedMessages(id, {}),
      headSeq: (id) => bus.lastSeqFor(id),
      loadNative: loadNativeMessages,
      now,
      ...(opts.recallProviders !== undefined ? { providers: opts.recallProviders } : {}),
      ...(opts.recallRankers !== undefined ? { rankers: opts.recallRankers } : {}),
    },
    opts.recall,
  );

  /** Is `taskId` still `running` in this session's projected transcript? */
  const hasRunningTask = (id: string, taskId: string): boolean =>
    projectedMessages(id, {}).some((message) =>
      message.blocks.some(
        (block) => block.type === 'task' && block.taskId === taskId && block.status === 'running',
      ),
    );

  /** Load a session and its adapter, optionally enforcing a capability gate. */
  const resolve = (id: string, gate?: CapabilityGate): { session: Session; adapter: AgentAdapter } => {
    const session = lifecycle.require(id);
    const adapter = registry.get(session.adapterId);
    if (gate?.kind === 'capability') requireCapability(adapter, gate.flag, gate.feature);
    if (gate?.kind === 'declared') requireDeclared(adapter, gate.flag, gate.feature);
    return { session, adapter };
  };

  /** Shared flow for changing a persistent session setting (`model`, `permissionMode` or `effort`). */
  const updateSetting = async (input: {
    id: string;
    rawValue: string | null;
    gate?: CapabilityGate;
    field: 'model' | 'permissionMode' | 'effort';
    /** What the harness reported on an EARLIER turn about this same setting. */
    reportedField: 'activeModel' | 'modeCurrent' | 'activeEffort';
    /** Telemetry derived from the old setting, also invalidated by the change. */
    clearUsageFields?: readonly (keyof NonNullable<Session['usage']>)[];
    /** Runs when the value actually changes: facts learned about the OLD value stop being true. */
    invalidate?: (session: Session) => void;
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
      input.invalidate?.(session);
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
    const known = await models.list(session.adapterId);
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
        await sessions.steer(id, text, {
          ...(promptOpts.clientRequestId ? { clientRequestId: promptOpts.clientRequestId } : {}),
          ...(promptOpts.context !== undefined ? { context: promptOpts.context } : {}),
          ...(promptOpts.recall !== undefined ? { recall: promptOpts.recall } : {}),
        });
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
      assertTurnOptions(adapter, promptOpts, session);

      // The session's selected effort rides every turn that does not override
      // it — unless the harness has since told us the current model offers
      // nothing (or not that level): some models simply have no adjustable
      // thinking level, and a stale selection must never fail their turns.
      // The selection stays recorded and resumes if the model changes back.
      const knownLevels = knownEfforts(adapter, session);
      const sessionEffort = session.effort;
      const effortUsable =
        sessionEffort !== undefined &&
        (knownLevels.length === 0 || knownLevels.some((level) => level.id === sessionEffort));
      const effectiveOpts: PromptOpts =
        promptOpts.effort === undefined && effortUsable && sessionEffort !== undefined
          ? { ...promptOpts, effort: sessionEffort }
          : promptOpts;
      const started = turns.start(session, adapter, text, effectiveOpts, {
        beforeRun: async () => {
          const outcome = await recallRuntime.recallForPrompt({
            session,
            text,
            opts: effectiveOpts.recall,
            ...(effectiveOpts.context !== undefined ? { explicitContext: effectiveOpts.context } : {}),
          });
          const blocks = [outcome.context, effectiveOpts.referencedContext].filter(
            (block): block is string => typeof block === 'string' && block.trim() !== '',
          );
          const prefix = blocks.join('\n\n');
          return {
            ...(prefix !== '' ? { outboundText: `${prefix}\n\n${text}` } : {}),
            ...(outcome.event !== undefined ? { event: outcome.event } : {}),
          };
        },
      });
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
        // The learned effort catalogue is a per-model fact too. Keeping the
        // previous model's levels would validate (and send) the selection
        // against a list this model may not offer; clearing it defers to the
        // next setup report — or to the declared list — instead. The
        // selection itself stays recorded and resumes if it applies again.
        invalidate: (session) => {
          session.availableEfforts = [];
          delete session.activeEffort;
        },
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

    async setEffort(id, effort) {
      const updated = await updateSetting({
        id,
        rawValue: effort,
        gate: { kind: 'capability', flag: 'effort', feature: 'take a thinking/effort level' },
        field: 'effort',
        reportedField: 'activeEffort',
        liveField: 'effort',
        validate: (adapter, session, next) => assertKnownEffort(adapter, next, session),
        publish: (sessionId, next) =>
          bus.publishRuntime({ type: 'session.effort', sessionId, effort: next }, sessionId),
      });
      // Keep the thought config option in step: it is the same fact wearing
      // the harness's vocabulary, and a client reading either must not see
      // the two disagree. Clearing (`null`) leaves the option's current
      // value alone — that is the harness's own report, default included.
      const next = normalise(effort);
      if (next !== null) {
        const thought = (updated.configOptions ?? []).find((option) => option.category === 'thought');
        if (thought) thought.current = next;
      }
      return updated;
    },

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
      const model = init.model ?? parent.model;
      const permissionMode = init.permissionMode ?? parent.permissionMode;
      const effort = init.effort ?? parent.effort;
      const child = sessions.create({
        ...init,
        adapterId: parent.adapterId,
        cwd: parent.cwd,
        parentSessionId: parent.id,
        onNoAnswer: init.onNoAnswer ?? parent.onNoAnswer,
        ...(model !== undefined ? { model } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(effort !== undefined ? { effort } : {}),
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

    async steer(id, text, opts) {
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
      if (text.includes('\0')) {
        throw new DirijenError(
          'INVALID_STATE',
          'steer text contains a NUL byte',
          'Remove \\0 from the steer text.',
        );
      }
      const handle = turns.handleOf(id);
      let steerWith: ((outbound: string) => Promise<void>) | null = null;
      if (handle?.steer !== undefined) {
        const steer = handle.steer.bind(handle);
        steerWith = (outbound) => steer(outbound);
      } else if (adapter.steer !== undefined) {
        const steer = adapter.steer.bind(adapter);
        steerWith = (outbound) => steer(session.id, outbound);
      }
      if (steerWith === null) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' does not support steer`,
          'Use onBusy: "queue" to send the prompt after this turn.',
        );
      }
      // Steers are follow-ups inside a running turn, so they need the same
      // explicit session-reference context treatment as a fresh prompt.
      // Recall is fail-open: a failed/timed-out lookup still sends the steer.
      let recallOutcome: Awaited<ReturnType<typeof recallRuntime.recallForPrompt>> | undefined;
      try {
        recallOutcome = await recallRuntime.recallForPrompt({
          session,
          text,
          opts: opts?.recall,
          ...(opts?.context !== undefined ? { explicitContext: opts.context } : {}),
        });
      } catch {
        recallOutcome = undefined;
      }
      const outboundBlocks = [recallOutcome?.context, opts?.referencedContext].filter(
        (block): block is string => typeof block === 'string' && block.trim() !== '',
      );
      const outboundPrefix = outboundBlocks.join('\n\n');
      const outboundText = outboundPrefix !== '' ? `${outboundPrefix}\n\n${text}` : text;
      await steerWith(outboundText);
      // Publish the clean steer bubble BEFORE recall.applied so transcript
      // projection attaches recall metadata to the steered message (same turn),
      // not to the earlier prompt that started the turn.
      bus.publishRuntime(
        {
          type: 'steer.sent',
          sessionId: id,
          turnId: live.id,
          text,
          ...(opts?.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
        },
        id,
      );
      if (recallOutcome?.event !== undefined) {
        bus.publishRuntime({ ...recallOutcome.event, sessionId: id, turnId: live.id }, id);
      }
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
      sessionLaunchOverrides.delete(session.id);
      queue.rejectSession(id, 'session closed');
      turns.abort(id, 'session closed');
      await turns.settled(id);
      await turns.closeHandle(id);
      expirePending(session, 'session closed');
      policy.forgetSession(id);
      lifecycle.setState(session, 'exited');
      bus.publishRuntime({ type: 'session.closed', sessionId: session.id }, session.id);
      projectorCache.delete(session.id);
      recallRuntime.resetSessionInjection(session.id);
      invalidateCompiledViews(session.id);
      store.deleteSession(session.id);
    },

    messages(id, messageOpts = {}) {
      lifecycle.require(id);
      return projectedMessages(id, messageOpts);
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
      const redacted = redactSecrets(digest.markdown);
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
      return { messages: projectedMessages(id, messageOpts), headSeq: bus.lastSeqFor(id) };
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
      // The thought option IS the effort selection in the harness's
      // vocabulary: setting it generically must move the first-class field
      // too, or the next turn would run at the old level.
      if (option.category === 'thought' && typeof value === 'string') {
        session.effort = value;
        session.activeEffort = value;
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
        const finished = bus.publishAgent({
          sessionId: session.id,
          adapterId: adapter.id,
          parentSessionId: session.parentSessionId,
          event: { type: 'task.finished', taskId, status: 'cancelled' },
        });
        const noticed = bus.publishAgent({
          sessionId: session.id,
          adapterId: adapter.id,
          parentSessionId: session.parentSessionId,
          event: {
            type: 'notice',
            level: 'warning',
            message: `background task '${taskId}' marked cancelled — no live session could stop it`,
          },
        });
        session.lastSeq = noticed.seq ?? finished.seq;
        store.putSession(session);
        return;
      }
      requireDeclared(adapter, 'tasks', 'stop a background task');
      throw new DirijenError('INVALID_STATE', `no live session can stop task '${taskId}'`);
    },

    async mcpServers(id, mcpOpts) {
      const { session, adapter } = resolve(id);
      return resolveSessionMcp({
        session,
        adapter,
        handle: turns.handleOf(id),
        ...(opts.env !== undefined ? { env: opts.env } : {}),
        bus,
        lifecycle,
        log: ctx.log,
        ...(mcpOpts?.refresh !== undefined ? { refresh: mcpOpts.refresh } : {}),
      });
    },

    async prepare(id, prepareOpts = {}) {
      const { session, adapter } = resolve(id);
      await Promise.all([
        session.commands.length === 0 && adapter.listCommands
          ? adapter
              .listCommands({
                cwd: session.cwd,
                ...(opts.env !== undefined ? { env: opts.env } : {}),
              })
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
              ...(opts.env !== undefined ? { env: opts.env } : {}),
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
              ...(opts.env !== undefined ? { env: opts.env } : {}),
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
      return adapter.listCommands({
        ...(cmdOpts.cwd !== undefined ? { cwd: cmdOpts.cwd } : {}),
        ...(opts.env !== undefined ? { env: opts.env } : {}),
      });
    },

    async adapterMcpServers(adapterId, mcpOpts = {}) {
      const adapter = registry.get(adapterId);
      if (!adapter.listMcpServers) return [];
      return adapter.listMcpServers({
        ...(mcpOpts.cwd !== undefined ? { cwd: mcpOpts.cwd } : {}),
        ...(opts.env !== undefined ? { env: opts.env } : {}),
      });
    },

    async inspectIntegrations(adapterId, inspectOpts) {
      const adapter = registry.get(adapterId);
      if (!adapter.inspectIntegrations) {
        return inspectOpts.targets.map((target) => ({
          id: target.id,
          kind: target.kind,
          installed: false,
          supported: false,
          detail: 'This harness does not support integration inspection.',
        }));
      }
      const env: Record<string, string> = { ...(opts.env ?? {}), ...(inspectOpts.env ?? {}) };
      return adapter.inspectIntegrations({
        targets: inspectOpts.targets,
        ...(inspectOpts.cwd !== undefined ? { cwd: inspectOpts.cwd } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
      });
    },

    async installIntegration(adapterId, installOpts) {
      const adapter = registry.get(adapterId);
      if (!adapter.installIntegration) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapterId}' cannot install integrations`,
          'This harness does not support installing host integrations.',
        );
      }
      const env: Record<string, string> = { ...(opts.env ?? {}), ...(installOpts.env ?? {}) };
      return adapter.installIntegration({
        target: installOpts.target,
        ...(installOpts.cwd !== undefined ? { cwd: installOpts.cwd } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
      });
    },

    async delete(id) {
      await sessions.close(id);
      projectorCache.delete(id);
      recallRuntime.resetSessionInjection(id);
      invalidateCompiledViews(id);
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
        ...(opts.env !== undefined ? { env: opts.env } : {}),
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
      return adapter.listNativeSessions({
        ...(listOpts.cwd !== undefined ? { cwd: listOpts.cwd } : {}),
        ...(opts.env !== undefined ? { env: opts.env } : {}),
      });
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
        // Lifetimes the previous process left at `running` in the transcript:
        // their finish died with it (hard kill, crash) and no new process will
        // ever deliver it — the queue that carried it is gone. Close them as
        // cancelled in the log (idempotent: a second boot finds none open),
        // with one notice saying so, instead of stranding a spinner that
        // repaints on every load. Skipped while a turn is running (cannot
        // happen at startup, but `recover()` must never rewrite under one).
        if (!turns.isRunning(session.id)) {
          const openTasks = new Set<string>();
          const openSubagents = new Set<string>();
          for (const message of projectedMessages(session.id, {})) {
            for (const block of message.blocks) {
              if (block.type === 'task' && block.status === 'running') openTasks.add(block.taskId);
              else if (block.type === 'subagent' && block.status === 'running')
                openSubagents.add(block.agentId);
            }
          }
          if (openTasks.size > 0 || openSubagents.size > 0) {
            const publish = (event: AgentEvent): void => {
              const item = bus.publishAgent({
                sessionId: session.id,
                adapterId: session.adapterId,
                parentSessionId: session.parentSessionId,
                event,
              });
              session.lastSeq = item.seq;
            };
            for (const taskId of openTasks) publish({ type: 'task.finished', taskId, status: 'cancelled' });
            for (const agentId of openSubagents) {
              publish({ type: 'subagent.finished', agentId, status: 'cancelled' });
            }
            const parts: string[] = [];
            if (openTasks.size > 0) {
              parts.push(`${openTasks.size} background task${openTasks.size === 1 ? '' : 's'} still running`);
            }
            if (openSubagents.size > 0) {
              parts.push(
                `${openSubagents.size} subagent${openSubagents.size === 1 ? '' : 's'} still running`,
              );
            }
            publish({
              type: 'notice',
              level: 'warning',
              message: `marked ${parts.join(', ')} cancelled on startup — still running when the previous runtime stopped`,
            });
          }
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
      projectorCache.clear();
      recallRuntime.clearInjection();
      invalidateCompiledViews();
      queue.rejectAll('runtime closing');
      await turns.abortAll('runtime closing');
      await turns.closeAll();
    },
  };

  return sessions;
}

import { dirname, join, resolve } from 'node:path';
import { type ApprovalPins, type SqlDatabase, type SqlDriver, STATE_DIR_NAME } from '@dirijen/platform';
import type { Dirijen } from '@dirijen/protocol';
import type * as Clock from 'effect/Clock';
import { createAttentionBridge } from './attention.ts';
import { createAuthority } from './authority.ts';
import { MethodRegistry } from './broker/dispatch.ts';
import type { UsageProfileRegistry } from './budget/profiles.ts';
import { createRunBudgets, type RunBudgets } from './budget/service.ts';
import { CatalogTierRegistry } from './catalog/tiers.ts';
import { type CatalogService, createCatalog } from './catalog.ts';
import { createDelegationService } from './delegation/service.ts';
import { createRuntimeDelegationPort } from './delegation/session-port.ts';
import type { DelegationService } from './delegation/types.ts';
import { EventTypeRegistry } from './events.ts';
import { newParticipantId, participantAddress } from './ids.ts';
import { createWorkspaceIntegrator } from './integrate/workspace.ts';
import type { CoordinationFsPort } from './io-ports.ts';
import { defaultCoordinationFs } from './io-ports.ts';
import { createJournal, type JournalService } from './journal.ts';
import { createKeyedMutex } from './lock/keyed-mutex.ts';
import { createMailbox } from './mailbox.ts';
import { createMessaging } from './messaging/service.ts';
import { createParentWake, type ParentWakeOptions, type WakeDelivery } from './parent-wake.ts';
import { createRootCoordinator } from './participant/coordinator.ts';
import { isRootCoordinator, isTerminalParticipantState } from './participant/fsm.ts';
import { createParticipantService, type ParticipantService, type SessionActorLease } from './participant.ts';
import type { RecipeGuidanceLookupForCwd } from './recipes/guidance.ts';
import { type PreparedRecipeRun, prepareRecipeRunFlow } from './recipes/prepare-run.ts';
import { createRecipeRegistry, type RecipeRegistry } from './recipes/registry.ts';
import { createRunService } from './runs.ts';
import { createStateStore, type StateStoreOptions } from './state-store.ts';
import { type CoordStore, openCoordStore } from './store.ts';
import type {
  AttentionBridgePort,
  AuthorityPort,
  CoordHooksPort,
  CoordMessage,
  IntegrateStrategy,
  MailboxPort,
  Participant,
  ParticipantId,
  RunPort,
  StateStorePort,
  WorkspacePort,
} from './types.ts';
import { isMidTurn, openerSeat } from './wake/recipient.ts';
import type { WatchLimits } from './watch/contracts.ts';
import { createWatch, type WatchService } from './watch.ts';
import { createWorkspaceService, type GitRunner, type WorkspaceConfig } from './workspace.ts';

export type { PreparedRecipeRun } from './recipes/prepare-run.ts';
export interface CoordService {
  readonly store: CoordStore;
  readonly runs: RunPort;
  readonly state: StateStorePort;
  readonly journal: JournalService;
  readonly mailbox: MailboxPort;
  readonly authority: AuthorityPort;
  readonly catalog: CatalogService;
  readonly eventTypes: EventTypeRegistry;
  readonly methods: MethodRegistry;
  readonly catalogTiers: CatalogTierRegistry;
  readonly recipes: RecipeRegistry;
  readonly participants: ParticipantService;
  /** Tasks one chat hands to another. Only a person's host creates them; agents have no method for it. */
  readonly delegations: DelegationService;
  readonly watch: WatchService;
  readonly workspace: WorkspacePort;
  readonly attention: AttentionBridgePort;
  /** Per-root token and cost budgets; only the host may set them. */
  readonly budgets: RunBudgets;
  readonly hooks?: CoordHooksPort;
  markObserved(participantId: ParticipantId, eventSeqs: readonly number[]): void;
  /**
   * Bind a coordination recipe to this session's run: promote an origin run in
   * place, reuse a matching active recipe, roll over a closed/stale-idle run,
   * or fail closed (`ACTIVE_RECIPE_RUN`) while live workers/asks exist.
   */
  prepareRecipeRun(
    sessionId: string,
    recipeId: string,
    opts?: { readonly cwd?: string },
  ): Promise<PreparedRecipeRun>;
  ensureOriginRun(input: {
    readonly sessionId: string;
    readonly cwd?: string;
    readonly name?: string;
    /** Allow attaching a parent session that is mid-turn (direct CLI spawn). */
    readonly allowWorkingSession?: boolean;
  }): Promise<Participant>;
  /**
   * Resolve a session's coordination actor and return its own scoped lease
   * token (existing participant or freshly ensured origin coordinator).
   */
  sessionActorLease(
    sessionId: string,
    opts?: { readonly cwd?: string; readonly allowWorkingSession?: boolean },
  ): Promise<SessionActorLease>;
  /** Wake a participant with the structured prompt for one ask message. */
  wakeForMessage(message: CoordMessage): Promise<void>;
  reconcileOnBoot(): Promise<void>;
  integrateWorkspace(
    participantId: ParticipantId,
    opts: {
      readonly strategy: IntegrateStrategy;
      readonly keepConflict?: boolean;
      readonly keepWorktree?: boolean;
      readonly dryRun?: boolean;
    },
  ): Promise<{
    readonly status: 'integrated' | 'discarded' | 'conflict';
    readonly dryRun?: boolean;
    readonly message?: string;
  }>;
  launchOverrideForSession(sessionId: string): { env: Record<string, string> } | undefined;
  setEndpointResolver(fn: () => string | undefined): void;
  close(): Promise<void>;
}
export interface CoordServiceOptions {
  readonly path?: string;
  readonly db?: SqlDatabase;
  readonly driver?: SqlDriver;
  readonly dirijen?: Dirijen;
  readonly stateDir?: string;
  readonly workspace?: WorkspacePort;
  readonly attention?: AttentionBridgePort;
  readonly hooks?: CoordHooksPort;
  /** The host's notion of an archived chat; an archived one cannot be delegated to. */
  readonly isSessionArchived?: (sessionId: string) => boolean | Promise<boolean>;
  readonly settleDelayMs?: number;
  readonly wakeDebounceMs?: number;
  readonly now?: () => number;
  /** Named watcher buffer/debounce/cleanup limits. */
  readonly watchLimits?: Partial<WatchLimits>;
  /** Parent-wake debounce/summary/window options (excludes store/runtime/clock). */
  readonly parentWakeOptions?: Pick<
    ParentWakeOptions,
    'maxSummaryChars' | 'maxObservedEvents' | 'maxBufferedItems'
  >;
  /** Run-state blackboard size caps. */
  readonly stateLimits?: Pick<StateStoreOptions, 'maxKeyLength' | 'maxValueBytes' | 'maxEntriesPerRoot'>;
  /** Workspace lease layout/branch/git limits and integration policy. */
  readonly workspaceConfig?: Partial<WorkspaceConfig>;
  /** Operator approvals for repository worktree config; without them none is honoured. */
  readonly approvals?: ApprovalPins;
  /** Collision-suffix search ceiling for generated participant names. */
  readonly maxNameAttempts?: number;
  /** Optional Clock (for deterministic TestClock-backed watch timers). */
  readonly clock?: Clock.Clock;
  readonly retainEvents?: number;
  /** Host base environment used for spawned child sessions; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Default cwd for participant/coordinator creation; defaults to `process.cwd()`. */
  readonly cwd?: string;
  /** Injectable sync filesystem for workspace/catalog services. */
  readonly fs?: CoordinationFsPort;
  /** Injectable git runner forwarded to workspace leases. */
  readonly git?: GitRunner;
  /** Injectable journal event-type registry (defaults to a fresh seeded registry). */
  readonly eventTypes?: EventTypeRegistry;
  /** Injectable broker method registry (defaults to a fresh seeded registry). */
  readonly methods?: MethodRegistry;
  /** Injectable catalog tier registry (defaults to a fresh built-in registry). */
  readonly catalogTiers?: CatalogTierRegistry;
  /** How each adapter's usage reports add up, for spend budgets. */
  readonly usageProfiles?: UsageProfileRegistry;
}

export function coordDbPath(stateDir: string): string {
  return join(stateDir, 'dirijen.db');
}

export function createCoordService(opts: CoordServiceOptions): CoordService {
  const store = openCoordStore({
    ...(opts.path !== undefined ? { path: opts.path } : {}),
    ...(opts.db !== undefined ? { db: opts.db } : {}),
    ...(opts.driver !== undefined ? { driver: opts.driver } : {}),
    ...(opts.retainEvents !== undefined ? { retainEvents: opts.retainEvents } : {}),
  });
  const now = opts.now;
  const clockNow = now ?? (() => Date.now());
  const withIntegrationLock = createKeyedMutex((rootCwd: string) => resolve(rootCwd));
  const stateDir = opts.stateDir ?? (opts.path !== undefined ? dirname(opts.path) : undefined);
  const eventTypes = opts.eventTypes ?? new EventTypeRegistry();
  const methods = opts.methods ?? new MethodRegistry();
  const catalogTiers = opts.catalogTiers ?? new CatalogTierRegistry();
  const recipes = createRecipeRegistry({
    fs: opts.fs ?? defaultCoordinationFs,
    stateDir: stateDir ?? resolve(opts.cwd ?? process.cwd(), STATE_DIR_NAME),
    defaultCwd: opts.cwd ?? process.cwd(),
  });
  const recipeLookup: RecipeGuidanceLookupForCwd = (cwd) => recipes.asGuidanceLookup(cwd);

  const journal = createJournal({
    store,
    ...(now !== undefined ? { now } : {}),
    ...(opts.clock !== undefined ? { clock: opts.clock } : {}),
    eventTypes,
  });
  // `rawMailbox` stores mail and never wakes; `mailbox` (the public port) adds the
  // recipient check and the delivery policy. Internals that must not wake use the raw one.
  const rawMailbox = createMailbox({
    store,
    journal,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    ...(now !== undefined ? { now } : {}),
  });
  let participantsRef: ParticipantService | null = null;
  const state = createStateStore({
    store,
    journal,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    ...(now !== undefined ? { now } : {}),
    recipes: recipeLookup,
    ...(opts.stateLimits !== undefined ? { ...opts.stateLimits } : {}),
  });
  const runs = createRunService({
    store,
    journal,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    state,
    recipes: recipeLookup,
    onCancelActiveRun: async (run, reason) => {
      const active = store
        .listParticipants({ rootId: run.id })
        .filter((p) => !isRootCoordinator(p) && !isTerminalParticipantState(p.state));
      // Cancel queued participants before running ones so freeing slots cannot promote siblings mid-shutdown.
      active.sort((a, b) => (a.state === 'queued' ? 0 : 1) - (b.state === 'queued' ? 0 : 1));
      for (const child of active) {
        const fresh = store.getParticipant(child.id);
        if (fresh === null || isTerminalParticipantState(fresh.state)) continue;
        await participantsRef
          ?.cancel(fresh.id, reason ?? `run_${run.state}`, { cascade: true })
          .catch(() => {});
      }
      const pendingEscalations = store.listMessages({
        rootId: run.id,
        kind: ['escalation'],
        status: ['pending', 'delivered'],
      });
      for (const esc of pendingEscalations) {
        await rawMailbox.expire(esc.id).catch(() => {});
      }
    },
    ...(now !== undefined ? { now } : {}),
  });
  const authority = createAuthority({ store, ...(now !== undefined ? { now } : {}) });
  const catalog = createCatalog({
    store,
    ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
    ...(now !== undefined ? { now } : {}),
    ...(opts.fs !== undefined ? { fs: opts.fs } : {}),
    tiers: catalogTiers,
  });

  const deliverWake: WakeDelivery = async (target, text, context) => {
    const runtime = opts.dirijen;
    if (runtime === undefined || target.sessionId === null) return;
    if (context.via === 'participant' && participantsRef !== null) {
      await participantsRef.prompt(target.id, text, { onBusy: context.onBusy });
      return;
    }
    await runtime.sessions.prompt(target.sessionId, text, {
      await: false,
      onBusy: 'queue',
      clientRequestId: context.clientRequestId,
    });
  };
  const budgets = createRunBudgets({
    store,
    journal,
    dirijen: opts.dirijen,
    profiles: opts.usageProfiles,
    notify: async (rootId, body) => {
      if (store.getParticipant(rootId) === null) return;
      const address = participantAddress(rootId);
      await rawMailbox.send({ from: address, to: address, rootId, kind: 'notice', body });
    },
    onOpen: async () => {
      // Both still check the budget, so only what the new limit allows moves.
      const queued = store.listParticipants({ state: 'queued' });
      for (const rootId of new Set(queued.map((p) => p.rootId))) {
        await participantsRef?.promoteNextQueued(rootId);
      }
      for (const owed of store.listDeliveries({ states: ['pending'] })) {
        const target = store.getParticipantByAddress(owed.to);
        if (target !== null) parentWake.wakeRecipient(target.id);
      }
    },
  });
  const parentWake = createParentWake({
    store,
    isHeld: (target) => budgets.isExhausted(target.rootId),
    standIn: (target) => openerSeat(store, target),
    isBusy: (seat) => isMidTurn(opts.dirijen, seat),
    ...(opts.dirijen !== undefined ? { deliver: deliverWake } : {}),
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    // Late-bound: the messaging service needs the scheduler, and the scheduler sends notices through it.
    mailbox: {
      send: (input) => mailbox.send(input),
      expire: (id) => rawMailbox.expire(id),
    },
    ...(now !== undefined ? { now } : {}),
    ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
    ...(opts.wakeDebounceMs !== undefined ? { wakeDebounceMs: opts.wakeDebounceMs } : {}),
    ...(opts.parentWakeOptions !== undefined ? { ...opts.parentWakeOptions } : {}),
    ...(opts.clock !== undefined ? { clock: opts.clock } : {}),
  });
  const mailbox = createMessaging({
    store,
    mailbox: rawMailbox,
    wake: parentWake,
    now: clockNow,
  });
  const workspace =
    opts.workspace ??
    createWorkspaceService({
      store,
      journal,
      ...(now !== undefined ? { now } : {}),
      ...(opts.fs !== undefined ? { fs: opts.fs } : {}),
      ...(opts.git !== undefined ? { git: opts.git } : {}),
      ...(opts.workspaceConfig !== undefined ? { config: opts.workspaceConfig } : {}),
      ...(opts.approvals !== undefined ? { approvals: opts.approvals } : {}),
    });
  const integrateWorkspace = createWorkspaceIntegrator({
    store,
    journal,
    workspace,
    hooks: opts.hooks,
    now: clockNow,
    withLock: withIntegrationLock,
  });
  const attention =
    opts.attention ??
    createAttentionBridge({
      store,
      journal,
      mailbox: rawMailbox,
      ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
      ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
      onEscalated: (message, eventSeq) => parentWake.wakeForMessage(message, eventSeq),
      ...(now !== undefined ? { now } : {}),
    });

  const watch = createWatch({
    store,
    journal,
    mailbox: rawMailbox,
    ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    parentWake,
    ...(opts.settleDelayMs !== undefined ? { settleDelayMs: opts.settleDelayMs } : {}),
    ...(opts.watchLimits !== undefined ? { limits: opts.watchLimits } : {}),
    ...(now !== undefined ? { now } : {}),
    ...(opts.clock !== undefined ? { clock: opts.clock } : {}),
    observeItem: budgets.observe,
    onSlotFreed: async (rootId) => {
      if (participantsRef !== null) {
        await participantsRef.promoteNextQueued(rootId);
      }
    },
    onAttentionRequested: async (participant, request) => {
      await attention.escalate(participant.id, request);
    },
  });

  const delegations = createDelegationService({
    store,
    port: createRuntimeDelegationPort({
      dirijen: opts.dirijen,
      ...(opts.isSessionArchived !== undefined ? { isArchived: opts.isSessionArchived } : {}),
    }),
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    ...(now !== undefined ? { now } : {}),
  });

  const participants = createParticipantService({
    store,
    journal,
    mailbox: rawMailbox,
    authority,
    catalog,
    watch,
    parentWake,
    budget: budgets,
    ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
    workspace,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(now !== undefined ? { now } : {}),
    ...(opts.maxNameAttempts !== undefined ? { maxNameAttempts: opts.maxNameAttempts } : {}),
  });
  participantsRef = participants;

  return {
    store,
    runs,
    state,
    journal,
    mailbox,
    authority,
    catalog,
    eventTypes,
    methods,
    catalogTiers,
    recipes,
    participants,
    delegations,
    watch,
    workspace,
    attention,
    budgets,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    markObserved: (participantId, eventSeqs) => parentWake.markObserved(participantId, eventSeqs),
    prepareRecipeRun: (sessionId, recipeId, prepareOpts) =>
      prepareRecipeRunFlow(
        {
          store,
          runs,
          participants,
          recipes,
          recipeLookup,
          ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
          ...(now !== undefined ? { now } : {}),
        },
        sessionId,
        recipeId,
        prepareOpts,
      ),
    ensureOriginRun: (input) => participants.ensureOriginRun(input),
    sessionActorLease: (sessionId, actorOpts) =>
      participants.resolveSessionActor({
        sessionId,
        ...(actorOpts?.cwd !== undefined ? { cwd: actorOpts.cwd } : {}),
        ...(actorOpts?.allowWorkingSession !== undefined
          ? { allowWorkingSession: actorOpts.allowWorkingSession }
          : {}),
      }),
    async wakeForMessage(message) {
      parentWake.wakeForMessage(message);
    },
    async reconcileOnBoot() {
      await participants.rehydrateActiveTokens();
      // Spend the last process had not counted, before anything queued can start.
      await budgets.sync();
      await watch.reconcileOnBoot();
      // Mail that was owed when the host stopped is sent again, after boot has settled
      // children lost to the restart so their notices are replayed too.
      parentWake.recover();
      await delegations.recover();
    },
    integrateWorkspace,
    launchOverrideForSession: (sessionId) => participants.launchOverrideForSession(sessionId),
    setEndpointResolver: (fn) => participants.setEndpointResolver(fn),
    async close() {
      participants.shutdown();
      await delegations.close();
      await watch.close();
      budgets.close();
      await parentWake.close();
      journal.close();
      store.close();
    },
  };
}

/** Ensure the virtual coordinator participant exists (scoped by cwd or explicit rootId). */
export function ensureCoordinatorParticipant(
  service: Pick<CoordService, 'store'>,
  opts: { readonly cwd?: string; readonly rootId?: ParticipantId; readonly now?: () => number } = {},
): Participant {
  const cwd = opts.cwd ?? process.cwd();
  if (opts.rootId !== undefined) {
    const byId = service.store.getParticipant(opts.rootId);
    if (byId !== null) return byId;
  }
  const existing = service.store.findCoordinatorByCwd(cwd) ?? service.store.findCoordinator();
  if (existing !== null && (opts.cwd === undefined || existing.cwd === cwd)) return existing;

  const now = opts.now ?? (() => Date.now());
  return createRootCoordinator(service.store, {
    id: opts.rootId ?? newParticipantId(),
    cwd,
    createdAt: now(),
    run: {},
  }).participant;
}

import { dirname, join, resolve } from 'node:path';
import type { SqlDatabase, SqlDriver } from '@dirijen/platform';
import type { Dirijen } from '@dirijen/protocol';
import type { Clock } from 'effect';
import { createAttentionBridge } from './attention.ts';
import { createAuthority } from './authority.ts';
import { createCatalog } from './catalog.ts';
import { newParticipantId, participantAddress } from './ids.ts';
import { createJournal, type JournalService } from './journal.ts';
import { createMailbox } from './mailbox.ts';
import { buildCoordMessageWakePrompt, createParentWake } from './parent-wake.ts';
import { createParticipantService, type ParticipantService } from './participant.ts';
import { isRootCoordinator, isTerminalParticipantState } from './participant-fsm.ts';
import { createRunService } from './runs.ts';
import { createStateStore } from './state-store.ts';
import { type CoordStore, openCoordStore } from './store.ts';
import type {
  AttentionBridgePort,
  AuthorityPort,
  CatalogPort,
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
import { CoordError } from './types.ts';
import { createWatch, type WatchService } from './watch.ts';
import { createWorkspaceService } from './workspace.ts';

export interface CoordService {
  readonly store: CoordStore;
  readonly runs: RunPort;
  readonly state: StateStorePort;
  readonly journal: JournalService;
  readonly mailbox: MailboxPort;
  readonly authority: AuthorityPort;
  readonly catalog: CatalogPort;
  readonly participants: ParticipantService;
  readonly watch: WatchService;
  readonly workspace: WorkspacePort;
  readonly attention: AttentionBridgePort;
  readonly hooks?: CoordHooksPort;
  markObserved(participantId: ParticipantId, eventSeqs: readonly number[]): void;
  ensureOriginRun(input: {
    readonly sessionId: string;
    readonly cwd?: string;
    readonly name?: string;
    /** Allow attaching a parent session that is mid-turn (direct CLI spawn). */
    readonly allowWorkingSession?: boolean;
  }): Promise<Participant>;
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
  readonly settleDelayMs?: number;
  readonly wakeDebounceMs?: number;
  readonly now?: () => number;
  /** Optional Clock (for deterministic TestClock-backed watch timers). */
  readonly clock?: Clock.Clock;
  readonly retainEvents?: number;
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
  const stateDir = opts.stateDir ?? (opts.path !== undefined ? dirname(opts.path) : undefined);
  const integrationLocks = new Map<string, Promise<unknown>>();
  const withIntegrationLock = async <T>(rootCwd: string, fn: () => Promise<T>): Promise<T> => {
    const key = resolve(rootCwd);
    const prev = integrationLocks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    integrationLocks.set(key, next);
    try {
      return await next;
    } finally {
      if (integrationLocks.get(key) === next) {
        integrationLocks.delete(key);
      }
    }
  };

  const journal = createJournal({
    store,
    ...(now !== undefined ? { now } : {}),
    ...(opts.clock !== undefined ? { clock: opts.clock } : {}),
  });
  const mailbox = createMailbox({
    store,
    journal,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    ...(now !== undefined ? { now } : {}),
  });
  let participantsRef: ParticipantService | null = null;
  const runs = createRunService({
    store,
    journal,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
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
        await mailbox.expire(esc.id).catch(() => {});
      }
    },
    ...(now !== undefined ? { now } : {}),
  });
  const state = createStateStore({
    store,
    journal,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    ...(now !== undefined ? { now } : {}),
  });
  const authority = createAuthority({ store, ...(now !== undefined ? { now } : {}) });
  const catalog = createCatalog({
    store,
    ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
    ...(now !== undefined ? { now } : {}),
  });

  const parentWake = createParentWake({
    store,
    ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
    ...(opts.wakeDebounceMs !== undefined ? { wakeDebounceMs: opts.wakeDebounceMs } : {}),
    ...(opts.clock !== undefined ? { clock: opts.clock } : {}),
  });
  const workspace =
    opts.workspace ?? createWorkspaceService({ store, journal, ...(now !== undefined ? { now } : {}) });
  const attention =
    opts.attention ??
    createAttentionBridge({
      store,
      journal,
      mailbox,
      ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
      ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
      onEscalated: (message, eventSeq) => parentWake.wakeForMessage(message, eventSeq),
      ...(now !== undefined ? { now } : {}),
    });

  const watch = createWatch({
    store,
    journal,
    mailbox,
    ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    parentWake,
    ...(opts.settleDelayMs !== undefined ? { settleDelayMs: opts.settleDelayMs } : {}),
    ...(now !== undefined ? { now } : {}),
    ...(opts.clock !== undefined ? { clock: opts.clock } : {}),
    onSlotFreed: async (rootId) => {
      if (participantsRef !== null) {
        await participantsRef.promoteNextQueued(rootId);
      }
    },
    onAttentionRequested: async (participant, request) => {
      await attention.escalate(participant.id, request);
    },
  });

  const participants = createParticipantService({
    store,
    journal,
    mailbox,
    authority,
    catalog,
    watch,
    parentWake,
    ...(opts.dirijen !== undefined ? { dirijen: opts.dirijen } : {}),
    workspace,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
    ...(now !== undefined ? { now } : {}),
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
    participants,
    watch,
    workspace,
    attention,
    ...(opts.hooks !== undefined ? { hooks: opts.hooks } : {}),
    markObserved: (participantId, eventSeqs) => parentWake.markObserved(participantId, eventSeqs),
    ensureOriginRun: (input) => participants.ensureOriginRun(input),
    async wakeForMessage(message) {
      const target = store.getParticipantByAddress(message.to);
      if (!target || target.sessionId === null) return;
      if (target.state === 'cancelled' || target.state === 'failed') return;
      const prompt = buildCoordMessageWakePrompt(message, target, store);
      await participants.prompt(target.id, prompt, { onBusy: 'queue' });
    },
    async reconcileOnBoot() {
      await participants.rehydrateActiveTokens();
      await watch.reconcileOnBoot();
    },
    async integrateWorkspace(participantId, integrateOpts) {
      const readTargetAndLease = (): {
        target: Participant;
        lease: NonNullable<Participant['workspace']>;
      } => {
        const target = store.getParticipant(participantId);
        if (!target) {
          throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${participantId}'`);
        }
        const lease = target.workspace ?? store.getWorkspaceByParticipant(target.id);
        if (!lease) {
          throw new CoordError(
            'WORKTREE_UNAVAILABLE',
            `participant '${target.id}' has no isolated workspace`,
          );
        }
        return { target, lease };
      };
      const initial = readTargetAndLease();
      return withIntegrationLock(initial.lease.rootCwd, async () => {
        const { target, lease } = readTargetAndLease();
        if (lease.integratedAt !== null) {
          throw new CoordError(
            'INVALID_STATE',
            `workspace '${lease.id}' was already integrated or discarded`,
          );
        }
        if (opts.hooks?.beforeIntegrate !== undefined) {
          const decision = await opts.hooks.beforeIntegrate({
            participant: target,
            lease,
            strategy: integrateOpts.strategy,
          });
          if (decision?.cancel === true) {
            throw new CoordError('UNAUTHORISED', decision.reason ?? 'integration cancelled by hook');
          }
        }

        const result = await workspace.integrate(lease, integrateOpts);
        const ts = (now ?? (() => Date.now()))();

        if (result.status !== 'conflict' && integrateOpts.dryRun !== true) {
          store.transaction(() => {
            store.markWorkspaceIntegrated(lease.id, ts);
            const freshTarget = store.getParticipant(target.id);
            if (freshTarget !== null) {
              store.putParticipant({
                ...freshTarget,
                workspace: { ...(freshTarget.workspace ?? lease), integratedAt: ts },
                updatedAt: ts,
              });
            }
          });
          await journal.append({
            type: integrateOpts.strategy === 'discard' ? 'workspace.discarded' : 'workspace.integrated',
            rootId: target.rootId,
            subjectId: target.id,
            data: { workspaceId: lease.id, strategy: integrateOpts.strategy, status: result.status },
          });
        }

        if (integrateOpts.dryRun !== true && opts.hooks?.afterIntegrate !== undefined) {
          await opts.hooks.afterIntegrate({
            participant: target,
            lease,
            strategy: integrateOpts.strategy,
            status: result.status,
          });
        }

        if (result.status === 'conflict' && integrateOpts.dryRun !== true) {
          throw new CoordError('WORKTREE_CONFLICT', result.message ?? 'worktree integration conflict');
        }
        return result;
      });
    },
    launchOverrideForSession: (sessionId) => participants.launchOverrideForSession(sessionId),
    setEndpointResolver: (fn) => participants.setEndpointResolver(fn),
    async close() {
      participants.shutdown();
      await watch.close();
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
  const ts = now();
  const id = opts.rootId ?? newParticipantId();
  const participant: Participant = {
    id,
    address: participantAddress(id),
    rootId: id,
    parentId: null,
    depth: 0,
    role: 'coordinator',
    sessionId: null,
    adapterId: null,
    model: null,
    cwd,
    state: 'running',
    turnCount: 0,
    createdAt: ts,
    updatedAt: ts,
  };
  service.store.putParticipant(participant);
  if (service.store.getRun(id) === null) {
    service.store.putRun({
      id,
      originSessionId: null,
      cwd,
      state: 'active',
      deadlineAt: null,
      createdAt: ts,
      updatedAt: ts,
    });
  }
  return participant;
}

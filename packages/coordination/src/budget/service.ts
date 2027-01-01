/**
 * Per-root spend budgets over tokens and cost.
 *
 * Every participant of a root, at any depth, adds to one total. A run at its
 * limit starts no new agent and no new turn: spawns and prompts fail with
 * `BUDGET_EXCEEDED`, queued participants stay queued and wakes stay owed. Turns
 * already running finish, so the total can pass the limit by what was in flight.
 * A run an agent creates also bills the agent's own run, so opening a new run is
 * not a way to get a fresh allowance.
 *
 * Only the host sets limits; no broker method or agent tool reaches `setRunBudget`
 * or `setHostDefault`.
 */
import { type Dirijen, errorMessage, type StreamItem } from '@dirijen/protocol';
import type { JournalService } from '../journal.ts';
import type { CoordStore } from '../store.ts';
import { CoordError, isCatalogAuthor, type LeaseClaims, type ParticipantId } from '../types.ts';
import { announceRunBudget } from './announce.ts';
import { type BudgetLedger, createBudgetLedger } from './ledger.ts';
import type { RunBudgetPatch, RunBudgetSettings } from './limits.ts';
import { UsageProfileRegistry } from './profiles.ts';
import { DIMENSION_SPECS, describeSpend, type RunBudgetStatus } from './status.ts';

export interface RunBudgetGate {
  isExhausted(rootId: ParticipantId): boolean;
  /** Throws `BUDGET_EXCEEDED` when the run may not start another agent or turn. */
  assertOpen(rootId: ParticipantId): void;
  /** Make `payerId` pay for everything spent in the newly created run `rootId` too. */
  billTo(rootId: ParticipantId, payerId: ParticipantId): void;
}

export interface RunBudgets extends RunBudgetGate {
  /** Record one runtime stream item. Never throws. */
  observe(item: StreamItem): Promise<void>;
  /** Replay retained history; already counted events add nothing. */
  sync(rootId?: ParticipantId): Promise<void>;
  status(rootId: ParticipantId): RunBudgetStatus;
  /** Operator input: override one run's limits, then start whatever that unblocks. */
  setRunBudget(rootId: ParticipantId, patch: RunBudgetPatch, actor?: string): Promise<RunBudgetStatus>;
  /** Operator input: the limit for every run without its own. Persists across restarts. */
  setHostDefault(patch: RunBudgetPatch): RunBudgetSettings;
  hostDefault(): RunBudgetSettings;
  close(): void;
}

/**
 * The run that pays for what an agent opens, after checking it still may. `undefined`
 * for the host and a person's CLI: their leases hold `catalog-write`, and no agent's does.
 */
export function agentPayer(
  budget: RunBudgetGate | undefined,
  claims: LeaseClaims | undefined,
): ParticipantId | undefined {
  if (claims === undefined || isCatalogAuthor(claims.scopes)) return undefined;
  budget?.assertOpen(claims.rootId);
  return claims.rootId;
}

export interface RunBudgetsOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  /** Leave a note in the run's mail without waking anyone. */
  readonly notify: (rootId: ParticipantId, body: string) => Promise<void>;
  /** A limit was raised: start whatever was waiting on it. */
  readonly onOpen: () => Promise<void>;
  readonly dirijen?: Dirijen | undefined;
  readonly profiles?: UsageProfileRegistry | undefined;
}

interface Intake {
  observe(item: StreamItem): Promise<void>;
  sync(rootId?: ParticipantId): Promise<void>;
  close(): void;
}

interface IntakeDeps {
  readonly store: CoordStore;
  readonly ledger: BudgetLedger;
  readonly profiles: UsageProfileRegistry;
  readonly dirijen: Dirijen | undefined;
  readonly announce: (rootId: ParticipantId) => Promise<void>;
  readonly warn: (label: string, error: unknown) => void;
  readonly isClosed: () => boolean;
}

/** Feed the ledger from the runtime: history first for each session, then live items. */
function createIntake(deps: IntakeDeps): Intake {
  const { store, ledger, profiles, dirijen, announce, warn, isClosed } = deps;
  /** Sessions whose retained history has been read in this process. */
  const synced = new Map<string, Promise<void>>();

  const hydrateProfiles = async (): Promise<void> => {
    if (typeof dirijen?.adapters?.list !== 'function') return;
    try {
      for (const info of await dirijen.adapters.list()) {
        if (info.usageProfile !== undefined && !profiles.has(info.id)) {
          profiles.register(info.id, info.usageProfile);
        }
      }
    } catch (error) {
      warn('adapter profile lookup', error);
    }
  };

  const replay = async (sessionId: string): Promise<void> => {
    if (typeof dirijen?.events.history !== 'function') return;
    const items = await dirijen.events.history({
      sessionId,
      types: ['usage', 'turn.completed'],
      includeRuntime: false,
    });
    if (!isClosed()) for (const item of items) ledger.apply(item);
  };

  const refresh = (sessionId: string): Promise<void> => {
    const pass = replay(sessionId).catch((error: unknown) => {
      synced.delete(sessionId);
      warn('history replay', error);
    });
    synced.set(sessionId, pass);
    return pass;
  };

  const sync: Intake['sync'] = async (rootId) => {
    if (isClosed()) return;
    await hydrateProfiles();
    const roots = new Set<ParticipantId>();
    for (const participant of store.listParticipants(rootId === undefined ? {} : { rootId })) {
      if (participant.sessionId === null) continue;
      roots.add(participant.rootId);
      await refresh(participant.sessionId);
    }
    for (const id of new Set([...roots].flatMap(ledger.payers))) await announce(id);
  };

  const record = async (item: StreamItem): Promise<void> => {
    if (item.stream === 'runtime') {
      if (item.event.type !== 'stream.lagged') return;
      // Events were dropped: read every session's history again.
      synced.clear();
      await sync();
      return;
    }
    if (item.event.type !== 'usage' && item.event.type !== 'turn.completed') return;
    const participant = store.getParticipantBySessionId(item.sessionId);
    if (participant === null) return;
    if (!profiles.has(item.adapterId)) await hydrateProfiles();
    await (synced.get(item.sessionId) ?? refresh(item.sessionId));
    ledger.apply(item);
    for (const id of ledger.payers(participant.rootId)) await announce(id);
  };

  return {
    sync,
    async observe(item) {
      if (isClosed()) return;
      try {
        await record(item);
      } catch (error) {
        warn('accounting', error);
      }
    },
    close: () => synced.clear(),
  };
}

export function createRunBudgets(opts: RunBudgetsOptions): RunBudgets {
  const { store, journal } = opts;
  const profiles = opts.profiles ?? new UsageProfileRegistry();
  const ledger = createBudgetLedger(store, profiles);
  let closed = false;

  const warn = (label: string, error: unknown): void => {
    if (!closed) console.warn(`[coordination] budget ${label} failed: ${errorMessage(error)}`);
  };
  const announce = async (rootId: ParticipantId): Promise<void> => {
    if (closed) return;
    try {
      await announceRunBudget({ ledger, journal, notify: opts.notify }, rootId);
    } catch (error) {
      warn('announcement', error);
    }
  };
  const intake = createIntake({
    store,
    ledger,
    profiles,
    dirijen: opts.dirijen,
    announce,
    warn,
    isClosed: () => closed,
  });

  const assertOpen: RunBudgets['assertOpen'] = (rootId) => {
    const out = ledger.exhausted(rootId);
    if (out === undefined) return;
    // Outside the caller's transaction, which this throw rolls back.
    queueMicrotask(() => void announce(out.rootId));
    const spent = describeSpend(out.dimension, ledger.status(out.rootId)[out.dimension]);
    throw new CoordError(
      'BUDGET_EXCEEDED',
      `run '${out.rootId}' reached its ${DIMENSION_SPECS[out.dimension].label} budget (${spent}); no new agents or turns will start.`,
      'Running turns finish and finished work is kept. Only an operator can raise the budget.',
    );
  };

  const setRunBudget: RunBudgets['setRunBudget'] = async (rootId, patch, actor) => {
    if (store.getRun(rootId) === null && store.getParticipant(rootId) === null) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', `no coordination run '${rootId}'`);
    }
    await intake.sync(rootId);
    ledger.patchRun(rootId, patch);
    const next = ledger.status(rootId);
    await journal.append({
      type: 'run.budget',
      rootId,
      subjectId: rootId,
      data: {
        runId: rootId,
        status: 'updated',
        tokens: next.tokens.limit,
        costUsd: next.costUsd.limit,
        ...(actor !== undefined ? { actor } : {}),
      },
    });
    await announce(rootId);
    await opts.onOpen();
    return next;
  };

  journal.subscribe((event) => {
    const { rootId } = event;
    // A newly added adapter may make a limit unenforceable; say so before it spends.
    if (event.type === 'participant.spawned' && rootId !== undefined) {
      queueMicrotask(() => void announce(rootId));
    }
    // An adopting session's earlier life was not spent on this run.
    const sessionId = event.data['sessionId'];
    if (event.type === 'coordinator.adopted' && typeof sessionId === 'string') {
      ledger.rebind(sessionId, event.ts);
    }
  });

  return {
    observe: intake.observe,
    sync: intake.sync,
    status: ledger.status,
    billTo: ledger.billTo,
    isExhausted: (rootId) => ledger.exhausted(rootId) !== undefined,
    assertOpen,
    setRunBudget,
    setHostDefault: ledger.patchHostDefault,
    hostDefault: ledger.hostDefault,
    close() {
      closed = true;
      intake.close();
    },
  };
}

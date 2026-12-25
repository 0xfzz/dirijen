/**
 * DIRECT — exercises the unified settlement pipeline in
 * `packages/coordination/src/settlement.ts` (`settleParticipant`,
 * `applySettlementTransition`, `completeSettlement`, `wakeParentOnSettlement`)
 * against in-memory fake store/journal/mailbox/hooks/parent-wake/authority/runtime
 * ports. Each scenario drives the same policy options used by the production
 * entry paths:
 *   - `cancel`: `participant.ts` cancel (cancelled+settled, cancel hook,
 *     afterCancel, cleanup, no wake/cascade/slot-free).
 *   - `fail` / `timeout`: `watch.ts` markFailed (turn.failed+settled, wake
 *     before hook, child cascade, slot-free; timeout reason/hook source).
 *   - `dependency_cancel` / `dependency_fail`: `participant/operations.ts`
 *     queued dependency settlement via transaction transition + complete
 *     (revoke before events, hook before wake, cancelled only on cancel).
 *   - `boot`: `watch/handlers.ts` reconcileOnBoot (expire asks, settled-only
 *     event with `error: host_restarted`, no hook/wake/cascade/slot-free).
 *   - `session_deleted`: `watch/handlers.ts` waiting session-deleted cancel
 *     (evict before, cancel+settled with reason, cancel hook, slot-free).
 *   - `report_failed`: `watch.ts` finalizeSettlement failure (settled source,
 *     wake before hook, child cascade, slot-free, terminal evict).
 *   - `terminal_skip`: markFailed on terminal participant is a no-op.
 *
 * State: `scenarioId` selects one bounded scenario; `scenarioHolds` records
 * the evaluated observable event/hook/wake/cascade/cleanup outcome.
 * Actions: `checkSettlementScenario(id)`.
 * Bounds: 9 literal scenarios, one participant plus at most one child, fixed
 * fake ports, deterministic clock (100).
 * Properties: every settlement path follows the centralized ordering and
 * cleanup policy (events, hooks, parent wake, cascade, slot-free) and terminal
 * participants are never re-settled.
 * Exclusions: SQL transactions/savepoints, real Effect timers, journal
 * retention, mailbox body delivery, authority token issuance, cascade depth > 1,
 * implicit report mailbox send, non-cancel recursive participant.cancel.
 */
import {
  applySettlementTransition,
  completeSettlement,
  type SettlementDeps,
  type SettleParticipantRequest,
  settleParticipant,
} from '../src/settlement.ts';
import type { Participant, ParticipantId } from '../src/types.ts';

type ScenarioId =
  | 'cancel'
  | 'fail'
  | 'timeout'
  | 'dependency_cancel'
  | 'dependency_fail'
  | 'boot'
  | 'session_deleted'
  | 'report_failed'
  | 'terminal_skip';

let scenarioId: ScenarioId | 'none' = 'none';
let scenarioHolds = true;

const participant = (
  id: string,
  rootId: string,
  parentId: string | null,
  state: Participant['state'],
  sessionId: string | null = `s_${id}`,
): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: rootId as ParticipantId,
  parentId: parentId === null ? null : (parentId as ParticipantId),
  depth: parentId === null ? 0 : 1,
  role: parentId === null ? 'coordinator' : 'worker',
  sessionId,
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state,
  turnCount: state === 'running' ? 1 : 0,
  createdAt: 1,
  updatedAt: 1,
});

interface RecordedEvent {
  type: string;
  subjectId: string;
  data: Record<string, unknown>;
  seq: number;
}

interface Harness {
  readonly store: unknown;
  readonly deps: SettlementDeps;
  readonly events: RecordedEvent[];
  readonly hookCalls: string[];
  readonly wakes: string[];
  readonly revoked: string[];
  readonly evicted: string[];
  readonly clearedBriefs: string[];
  readonly clearedTokens: string[];
  readonly expired: string[];
  readonly interrupted: string[];
  readonly slotFrees: string[];
  readonly queuedBriefIds: string[];
  readonly sentReports: string[];
  readonly getParticipant: (id: string) => Participant | null;
}

const makeHarness = (opts: {
  readonly participants: readonly Participant[];
  readonly asks?: readonly { id: string; from: string; rootId: string; kind: string }[];
  readonly closed?: boolean;
}): Harness => {
  const state = opts.participants.map((p) => ({ ...p }));
  const events: RecordedEvent[] = [];
  const hookCalls: string[] = [];
  const wakes: string[] = [];
  const revoked: string[] = [];
  const evicted: string[] = [];
  const clearedBriefs: string[] = [];
  const clearedTokens: string[] = [];
  const expired: string[] = [];
  const interrupted: string[] = [];
  const slotFrees: string[] = [];
  const queuedBriefIds = ['p1', 'p2', 'child'];
  const sentReports: string[] = [];
  let seq = 0;

  const find = (id: ParticipantId): Participant | null => {
    const found = state.find((p) => p.id === id);
    return found === undefined ? null : found;
  };

  const store = {
    transaction<T>(fn: () => T): T {
      return fn();
    },
    getParticipant(id: ParticipantId): Participant | null {
      return find(id);
    },
    putParticipant(p: Participant): void {
      const idx = state.findIndex((entry) => entry.id === p.id);
      if (idx >= 0) state[idx] = { ...p };
      else state.push({ ...p });
    },
    listParticipants(filter?: {
      readonly rootId?: string;
      readonly parentId?: string | null;
    }): Participant[] {
      return state.filter((p) => {
        if (filter?.rootId !== undefined && p.rootId !== filter.rootId) return false;
        if (filter?.parentId !== undefined && p.parentId !== filter.parentId) return false;
        return true;
      });
    },
    listMessages(filter: { readonly from?: string; readonly rootId?: string }): { readonly id: string }[] {
      return (opts.asks ?? [])
        .filter(
          (ask) =>
            (filter.from === undefined || ask.from === filter.from) &&
            (filter.rootId === undefined || ask.rootId === filter.rootId),
        )
        .map((ask) => ({ id: ask.id }));
    },
    setQueuedBrief(id: ParticipantId, brief: unknown): void {
      if (brief === null) {
        clearedBriefs.push(id);
        const idx = queuedBriefIds.indexOf(id);
        if (idx >= 0) queuedBriefIds.splice(idx, 1);
      }
    },
  };

  const parentWake = {
    wakeForMessage(): void {},
    wakeForParticipant(parent: Participant, summaryLine: string, eventSeq?: number): void {
      wakes.push(`${parent.id}:${summaryLine}:${String(eventSeq)}`);
    },
    markObserved(): void {},
    async close(): Promise<void> {},
  };

  const hooksPort = {
    async onSettled(payload: { readonly participant: Participant; readonly source: string }): Promise<void> {
      hookCalls.push(`settled:${payload.participant.id}:${payload.participant.state}:${payload.source}`);
    },
    async afterCancel(payload: {
      readonly participant: Participant;
      readonly reason?: string;
    }): Promise<void> {
      hookCalls.push(`afterCancel:${payload.participant.id}:${payload.reason ?? ''}`);
    },
  };

  const deps = {
    store: store as unknown as SettlementDeps['store'],
    journal: {
      async append(input: {
        type: string;
        subjectId?: string;
        data?: Record<string, unknown>;
      }): Promise<{ readonly seq: number }> {
        seq += 1;
        events.push({
          type: input.type,
          subjectId: input.subjectId ?? '',
          data: input.data ?? {},
          seq,
        });
        return { seq };
      },
    } as unknown as SettlementDeps['journal'],
    mailbox: {
      async expire(id: unknown): Promise<void> {
        expired.push(String(id));
      },
      async send(input: { body: string }): Promise<void> {
        sentReports.push(input.body);
      },
    } as unknown as SettlementDeps['mailbox'],
    hooks: hooksPort as unknown as SettlementDeps['hooks'],
    parentWake: parentWake as unknown as SettlementDeps['parentWake'],
    authority: {
      async revoke(id: ParticipantId): Promise<void> {
        revoked.push(id);
      },
    } as unknown as SettlementDeps['authority'],
    dirijen: {
      sessions: {
        async interrupt(sessionId: string): Promise<void> {
          interrupted.push(sessionId);
        },
      },
    } as unknown as SettlementDeps['dirijen'],
    now: () => 100,
    isClosed: () => opts.closed === true,
    evictParticipant: (id: ParticipantId): void => {
      evicted.push(id);
    },
    clearSessionToken: (sessionId: string): void => {
      clearedTokens.push(sessionId);
    },
    clearParticipantTimers: (id: ParticipantId): void => {
      evicted.push(`timers:${id}`);
    },
    onSlotFreed: async (rootId: ParticipantId): Promise<void> => {
      slotFrees.push(rootId);
    },
    warn: (): void => {},
    ...({} as Record<string, never>),
  } as unknown as SettlementDeps;

  return {
    store,
    deps,
    events,
    hookCalls,
    wakes,
    revoked,
    evicted,
    clearedBriefs,
    clearedTokens,
    expired,
    interrupted,
    slotFrees,
    queuedBriefIds,
    sentReports,
    getParticipant: (id) => find(id as ParticipantId),
  };
};

const evaluate = async (id: ScenarioId): Promise<boolean> => {
  if (id === 'cancel') {
    const p1 = participant('p1', 'root', null, 'running');
    const h = makeHarness({
      participants: [p1],
      asks: [{ id: 'm1', from: p1.address, rootId: 'root', kind: 'question' }],
    });
    const updated = await settleParticipant(h.deps, {
      participantId: p1.id,
      nextState: 'cancelled',
      transform: () => ({ error: 'stop', updatedAt: 100 }),
      skipIfTerminal: true,
      cleanup: {
        clearQueuedBrief: 'before',
        evict: { before: 'with-session' },
        clearSessionToken: true,
        interruptSession: {},
        expireAsks: true,
        revokeAuthority: 'before',
      },
      events: {
        cancelled: { reason: 'stop' },
        settled: { outcome: 'failed' },
      },
      hook: { source: 'cancel', afterCancel: { reason: 'stop' } },
    });
    return (
      updated !== null &&
      updated.state === 'cancelled' &&
      updated.error === 'stop' &&
      h.events.map((e) => e.type).join('|') === 'participant.cancelled|participant.settled' &&
      h.events[0]?.data['reason'] === 'stop' &&
      h.events[1]?.data['state'] === 'cancelled' &&
      h.events[1]?.data['outcome'] === 'failed' &&
      h.hookCalls.join('|') === 'settled:p1:cancelled:cancel|afterCancel:p1:stop' &&
      h.wakes.length === 0 &&
      h.slotFrees.length === 0 &&
      h.evicted.join('|') === 'p1' &&
      h.clearedBriefs.join('|') === 'p1' &&
      h.clearedTokens.join('|') === 's_p1' &&
      h.interrupted.join('|') === 's_p1' &&
      h.expired.join('|') === 'm1' &&
      h.revoked.join('|') === 'p1' &&
      h.getParticipant('p1')?.state === 'cancelled'
    );
  }

  if (id === 'fail' || id === 'timeout') {
    const parent = participant('parent', 'root', null, 'waiting', null);
    const p1 = participant('p1', 'root', 'parent', 'running');
    const child = participant('child', 'root', 'p1', 'running');
    const h = makeHarness({
      participants: [parent, p1, child],
      asks: [{ id: 'm1', from: p1.address, rootId: 'root', kind: 'question' }],
    });
    const timedOut = id === 'timeout';
    const failure = await settleParticipant(h.deps, {
      participantId: p1.id,
      nextState: 'failed',
      transform: () => ({ error: 'boom', updatedAt: 100 }),
      skipIfTerminal: true,
      cleanup: {
        evict: { before: 'without-session', after: 'with-session' },
        expireAsks: true,
        abortIfClosed: true,
        requireActiveSnapshot: true,
      },
      events: {
        turnFailed: { message: 'boom', ...(timedOut ? { reason: 'turn_timeout' } : {}) },
        settled: timedOut
          ? { outcome: 'failed', reason: 'turn_timeout' }
          : { outcome: 'failed', summary: 'boom' },
      },
      wakeParent: {
        summaryLine: (p) => `- ${p.name ?? p.id} (${p.role}) failed: boom`,
        timing: 'before-hook',
      },
      hook: { source: timedOut ? 'timeout' : 'error' },
      cascade: { reason: 'parent_failed' },
      slotFree: true,
    });
    return (
      failure !== null &&
      failure.state === 'failed' &&
      h.getParticipant('p1')?.state === 'failed' &&
      h.getParticipant('child')?.state === 'cancelled' &&
      h.events.map((e) => e.type).join('|') ===
        'participant.turn.failed|participant.settled|participant.cancelled|participant.settled' &&
      h.events[0]?.data['message'] === 'boom' &&
      (timedOut
        ? h.events[0]?.data['reason'] === 'turn_timeout' && h.events[1]?.data['reason'] === 'turn_timeout'
        : h.events[0]?.data['reason'] === undefined && h.events[1]?.data['summary'] === 'boom') &&
      h.events[2]?.data['reason'] === 'parent_failed' &&
      h.events[3]?.data['reason'] === 'parent_failed' &&
      h.hookCalls.join('|') ===
        `settled:p1:failed:${timedOut ? 'timeout' : 'error'}|settled:child:cancelled:error` &&
      h.wakes.length === 1 &&
      h.wakes[0] === 'parent:- p1 (worker) failed: boom:2' &&
      h.slotFrees.join('|') === 'root' &&
      h.expired.join('|') === 'm1' &&
      h.evicted.join('|') === 'p1|p1|child' &&
      h.interrupted.join('|') === 's_child'
    );
  }

  if (id === 'dependency_cancel' || id === 'dependency_fail') {
    const parent = participant('parent', 'root', null, 'waiting', null);
    const p1 = participant('p1', 'root', 'parent', 'queued', null);
    const h = makeHarness({ participants: [parent, p1] });
    const cancelled = id === 'dependency_cancel';
    const request: SettleParticipantRequest = {
      participantId: p1.id,
      nextState: cancelled ? 'cancelled' : 'failed',
      transform: () => ({ error: 'dependency_failed', updatedAt: 100 }),
      skipIfTerminal: true,
      cleanup: { clearQueuedBrief: 'inside-transaction', revokeAuthority: 'after' },
      events: {
        ...(cancelled ? { cancelled: { reason: 'dependency_failed' } } : {}),
        settled: { outcome: 'failed', reason: 'dependency_failed' },
      },
      hook: { source: cancelled ? 'cancel' : 'error' },
      wakeParent: {
        summaryLine: (p) => `- ${p.name ?? p.id} (${p.role}) ${p.state}: dependency_failed`,
        timing: 'after-hook',
      },
    };
    const transitioned = applySettlementTransition(h.deps, request);
    const updated = transitioned === null ? null : await completeSettlement(h.deps, request, transitioned);
    return (
      updated !== null &&
      updated.state === (cancelled ? 'cancelled' : 'failed') &&
      h.clearedBriefs.join('|') === 'p1' &&
      h.revoked.join('|') === 'p1' &&
      h.events.map((e) => e.type).join('|') ===
        (cancelled ? 'participant.cancelled|participant.settled' : 'participant.settled') &&
      h.hookCalls.join('|') === `settled:p1:${cancelled ? 'cancelled:cancel' : 'failed:error'}` &&
      h.wakes.length === 1 &&
      h.wakes[0] ===
        `parent:- p1 (worker) ${cancelled ? 'cancelled' : 'failed'}: dependency_failed:${cancelled ? 2 : 1}`
    );
  }

  if (id === 'boot') {
    const p1 = participant('p1', 'root', 'parent', 'running');
    const h = makeHarness({
      participants: [p1],
      asks: [{ id: 'm1', from: p1.address, rootId: 'root', kind: 'question' }],
    });
    const failed = await settleParticipant(h.deps, {
      participantId: p1.id,
      nextState: 'failed',
      transform: () => ({ error: 'host_restarted', updatedAt: 100 }),
      skipIfTerminal: true,
      cleanup: { expireAsks: true },
      events: { settled: { outcome: 'failed', error: 'host_restarted' } },
    });
    return (
      failed !== null &&
      failed.state === 'failed' &&
      failed.error === 'host_restarted' &&
      h.events.length === 1 &&
      h.events[0]?.type === 'participant.settled' &&
      h.events[0]?.data['error'] === 'host_restarted' &&
      h.hookCalls.length === 0 &&
      h.wakes.length === 0 &&
      h.slotFrees.length === 0 &&
      h.evicted.length === 0 &&
      h.expired.join('|') === 'm1'
    );
  }

  if (id === 'session_deleted') {
    const p1 = participant('p1', 'root', 'parent', 'waiting');
    const h = makeHarness({
      participants: [p1],
      asks: [{ id: 'm1', from: p1.address, rootId: 'root', kind: 'question' }],
    });
    const updated = await settleParticipant(h.deps, {
      participantId: p1.id,
      nextState: 'cancelled',
      transform: () => ({ error: 'session_deleted', updatedAt: 100 }),
      skipIfTerminal: true,
      cleanup: {
        evict: { before: 'with-session' },
        expireAsks: true,
      },
      events: {
        cancelled: { reason: 'session_deleted' },
        settled: { outcome: 'failed', reason: 'session_deleted' },
      },
      hook: { source: 'cancel' },
      slotFree: true,
    });
    return (
      updated !== null &&
      updated.state === 'cancelled' &&
      h.events.map((e) => e.type).join('|') === 'participant.cancelled|participant.settled' &&
      h.events[0]?.data['reason'] === 'session_deleted' &&
      h.events[1]?.data['reason'] === 'session_deleted' &&
      h.hookCalls.join('|') === 'settled:p1:cancelled:cancel' &&
      h.wakes.length === 0 &&
      h.slotFrees.join('|') === 'root' &&
      h.evicted.join('|') === 'p1' &&
      h.expired.join('|') === 'm1' &&
      h.clearedBriefs.length === 0
    );
  }

  if (id === 'report_failed') {
    const parent = participant('parent', 'root', null, 'waiting', null);
    const p1 = participant('p1', 'root', 'parent', 'running');
    const child = participant('child', 'root', 'p1', 'running');
    const h = makeHarness({ participants: [parent, p1, child] });
    const updated = await settleParticipant(h.deps, {
      participantId: p1.id,
      nextState: 'failed',
      transform: (current) => ({
        report: { outcome: 'failed', summary: 'bad' },
        reportSource: 'explicit_cli',
        updatedAt: current.updatedAt,
      }),
      throwIfMissing: true,
      cleanup: {
        clearTimers: true,
        evict: { after: 'with-session', afterIfTerminal: true },
      },
      events: { settled: { outcome: 'failed', summary: 'bad', source: 'explicit_cli' } },
      wakeParent: {
        summaryLine: (p) => `- ${p.name ?? p.id} (${p.role}) ${p.state}: bad`,
        timing: 'before-hook',
      },
      hook: { source: 'explicit_cli', onlyIfTerminal: true },
      cascade: { reason: 'parent_failed', whenState: 'failed' },
      slotFree: true,
    });
    return (
      updated !== null &&
      updated.state === 'failed' &&
      updated.report?.summary === 'bad' &&
      updated.reportSource === 'explicit_cli' &&
      h.events.map((e) => e.type).join('|') ===
        'participant.settled|participant.cancelled|participant.settled' &&
      h.events[0]?.data['source'] === 'explicit_cli' &&
      h.hookCalls.join('|') === 'settled:p1:failed:explicit_cli|settled:child:cancelled:error' &&
      h.wakes.length === 1 &&
      h.slotFrees.join('|') === 'root' &&
      h.evicted.join('|') === 'timers:p1|p1|child'
    );
  }

  // terminal_skip
  const p1 = participant('p1', 'root', 'parent', 'completed');
  const h = makeHarness({ participants: [p1] });
  const skipped = await settleParticipant(h.deps, {
    participantId: p1.id,
    nextState: 'failed',
    transform: () => ({ error: 'boom', updatedAt: 100 }),
    skipIfTerminal: true,
    cleanup: { evict: { before: 'without-session' }, expireAsks: true },
    events: { turnFailed: { message: 'boom' }, settled: { outcome: 'failed', summary: 'boom' } },
    hook: { source: 'error' },
    wakeParent: { summaryLine: () => 'never', timing: 'before-hook' },
    cascade: { reason: 'parent_failed' },
    slotFree: true,
  });
  return (
    skipped === null &&
    h.getParticipant('p1')?.state === 'completed' &&
    h.events.length === 0 &&
    h.hookCalls.length === 0 &&
    h.wakes.length === 0 &&
    h.slotFrees.length === 0 &&
    h.evicted.join('|') === 'p1'
  );
};

export const checkSettlementScenario = async (id: ScenarioId) => {
  scenarioId = id;
  scenarioHolds = await evaluate(id);
};

export const settlementScenariosHold = () => scenarioId === 'none' || scenarioHolds;

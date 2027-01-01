/**
 * The delegation port: creates, cancels and reports tasks, and runs one job at a
 * time per target so two tasks can never both start a turn there.
 */

import { errorMessage } from '@dirijen/protocol';
import { CoordError } from '../types.ts';
import { createDelegationFollower } from './follow.ts';
import { createDelegationRecords, type DelegationRecords } from './records.ts';
import { isOpenDelegation, OPEN_DELEGATION_STATES, REPORTABLE_DELEGATION_STATES } from './state.ts';
import { readDelegationTurn } from './turn-view.ts';
import type {
  Delegation,
  DelegationHooks,
  DelegationService,
  DelegationSessionPort,
  DelegationStore,
  PlanDelegationInput,
} from './types.ts';

export { DELEGATION_RESULT_MAX_CHARS } from './follow.ts';
export const DELEGATION_BRIEF_MAX_CHARS = 32_000;

export interface DelegationServiceOptions {
  readonly store: DelegationStore;
  readonly port: DelegationSessionPort;
  readonly hooks?: DelegationHooks;
  readonly now?: () => number;
  readonly warn?: (message: string) => void;
}

type InLane = <T>(key: string, job: () => Promise<T>) => Promise<T>;

function createLanes(): { readonly run: InLane; drain(): Promise<unknown> } {
  const lanes = new Map<string, Promise<unknown>>();
  return {
    run(key, job) {
      const next = (lanes.get(key) ?? Promise.resolve()).then(job, job);
      const settled = next.then(
        () => undefined,
        () => undefined,
      );
      lanes.set(key, settled);
      void settled.then(() => {
        if (lanes.get(key) === settled) lanes.delete(key);
      });
      return next;
    },
    drain: () => Promise.all(lanes.values()),
  };
}

const refuse = (reasons: readonly (string | false)[]): void => {
  const refusal = reasons.find((reason) => reason !== false);
  if (typeof refusal === 'string') throw new CoordError('INVALID_STATE', refusal);
};

const trimmedBrief = (raw: string): string => {
  const brief = raw.trim();
  refuse([
    brief === '' && 'a delegation needs a task',
    brief.length > DELEGATION_BRIEF_MAX_CHARS && `the task is over ${DELEGATION_BRIEF_MAX_CHARS} characters`,
  ]);
  return brief;
};

/** What any new task needs: a source chat that exists and a different target. */
async function assertPair(input: PlanDelegationInput, port: DelegationSessionPort): Promise<void> {
  refuse([
    input.clientRequestId.trim() === '' && 'a delegation needs a client request id',
    input.sourceSessionId === input.targetSessionId && 'a chat cannot delegate to itself',
  ]);
  if ((await port.snapshot(input.sourceSessionId)) === null) {
    throw new CoordError('PARTICIPANT_NOT_FOUND', `no session '${input.sourceSessionId}'`);
  }
}

const newDelegation = (input: PlanDelegationInput, brief: string, ts: number): Delegation => ({
  id: `dlg_${crypto.randomUUID()}`,
  sourceSessionId: input.sourceSessionId,
  targetSessionId: input.targetSessionId,
  clientRequestId: input.clientRequestId,
  brief,
  includeContext: input.includeContext === true,
  state: brief === '' ? 'planned' : 'submitted',
  turnId: null,
  turnSeq: null,
  resultSummary: null,
  resultTruncated: false,
  error: null,
  consumedAt: null,
  createdAt: ts,
  updatedAt: ts,
});

interface HandOverDeps {
  readonly store: DelegationStore;
  readonly records: DelegationRecords;
  readonly port: DelegationSessionPort;
  readonly now: () => number;
  /** Follow the target from now on and move its tasks along. */
  send(targetSessionId: string): Promise<void>;
}

/** The two halves of a hand-over: the person names a chat, then the agent writes the brief. */
function handOverOperations({
  store,
  records,
  port,
  now,
  send,
}: HandOverDeps): Pick<DelegationService, 'plan' | 'handOver' | 'planned'> {
  const planned = (sourceSessionId: string): Delegation[] =>
    store.listDelegations({ sourceSessionId, states: ['planned'] });
  const plannedFor = (source: string, target: string): Delegation | undefined =>
    planned(source).find((task) => task.targetSessionId === target);

  /** A chat doing someone's task may not pass work on, so tasks cannot chain or loop. */
  const assertNotDelegated = (sessionId: string): void => {
    const doing = store.listDelegations({
      targetSessionId: sessionId,
      states: ['working', 'input_required'],
    });
    if (doing.length > 0) {
      throw new CoordError('UNAUTHORISED', 'a chat doing a delegated task cannot delegate further');
    }
  };

  return {
    planned,
    async plan(input) {
      await assertPair(input, port);
      const target = await port.snapshot(input.targetSessionId);
      refuse([
        target === null && 'the target chat does not exist',
        target?.archived === true && 'the target chat is archived',
      ]);
      assertNotDelegated(input.sourceSessionId);
      // Looked up and inserted without awaiting between, so one pair waits once.
      const waiting = plannedFor(input.sourceSessionId, input.targetSessionId);
      if (waiting !== undefined) {
        return records.save(waiting.id, { includeContext: input.includeContext === true });
      }
      const delegation = newDelegation(input, '', now());
      await records.add(delegation);
      return delegation;
    },
    async handOver(input) {
      const brief = trimmedBrief(input.brief);
      assertNotDelegated(input.sourceSessionId);
      const waiting = plannedFor(input.sourceSessionId, input.targetSessionId);
      if (waiting === undefined) {
        throw new CoordError(
          'UNAUTHORISED',
          `no hand-over to '${input.targetSessionId}' is waiting: you can only delegate to a chat the person named`,
          'Ask the person to name the chat in their message (drop it on the composer and choose Delegate).',
        );
      }
      // Leaves `planned` before the first await, so a repeated call cannot send twice.
      await records.apply(waiting.id, 'handOver', { brief, createdAt: now() });
      await send(waiting.targetSessionId);
      return records.require(waiting.id);
    },
  };
}

/** Stop only the delegated turn: a later one belongs to whoever typed it. */
async function interruptTurnOf(delegation: Delegation, port: DelegationSessionPort): Promise<void> {
  const { targetSessionId, turnId, turnSeq } = delegation;
  if (turnId === null || turnSeq === null) return;
  if ((await port.snapshot(targetSessionId))?.running !== true) return;
  const turn = readDelegationTurn(await port.history(targetSessionId, turnSeq), turnId);
  if (!turn.done && turn.followUpTurnId === null) await port.interrupt(targetSessionId);
}

/** What the source chat has not been told yet. */
function resultOperations(
  store: DelegationStore,
  records: DelegationRecords,
  now: () => number,
): Pick<DelegationService, 'takeResults' | 'releaseResults'> {
  return {
    takeResults(sourceSessionId) {
      const results = store.listDelegations({
        sourceSessionId,
        states: REPORTABLE_DELEGATION_STATES,
        unconsumed: true,
      });
      // `updatedAt` stays when the task settled: it is what the card times the task by.
      return results.map((result) => records.save(result.id, { consumedAt: now() }, result.updatedAt));
    },
    releaseResults(ids) {
      for (const id of ids) {
        const found = store.getDelegation(id);
        if (found !== null && REPORTABLE_DELEGATION_STATES.includes(found.state)) {
          records.save(id, { consumedAt: null }, found.updatedAt);
        }
      }
    },
  };
}

export function createDelegationService(opts: DelegationServiceOptions): DelegationService {
  const { store, port } = opts;
  const now = opts.now ?? Date.now;
  const warn = opts.warn ?? ((message: string) => console.warn(message));
  const records = createDelegationRecords({ store, hooks: opts.hooks, now, warn });
  const lanes = createLanes();
  let closed = false;
  const advance = createDelegationFollower(port, records, () => closed);

  const openFor = (targetSessionId: string | null): Delegation[] =>
    store.listDelegations({
      states: OPEN_DELEGATION_STATES,
      ...(targetSessionId === null ? {} : { targetSessionId }),
    });

  const advanceTarget = (targetSessionId: string): Promise<void> =>
    lanes.run(targetSessionId, async () => {
      for (const delegation of openFor(targetSessionId)) {
        try {
          await advance(delegation.id);
        } catch (error) {
          warn(`[coordination] delegation ${delegation.id} could not advance: ${errorMessage(error)}`);
        }
      }
    });

  const advanceAll = async (targetSessionId: string | null): Promise<void> => {
    if (closed) return;
    const targets = new Set(openFor(targetSessionId).map((delegation) => delegation.targetSessionId));
    await Promise.all([...targets].map(advanceTarget));
  };

  // Listen only once there is a task to follow: a host that never delegates pays nothing.
  let unsubscribe: (() => Promise<void>) | null = null;
  const listen = (): void => {
    unsubscribe ??= port.subscribe((sessionId) => {
      void advanceAll(sessionId);
    });
  };

  const send = (targetSessionId: string): Promise<void> => {
    // Before the send, so the turn cannot end unheard.
    listen();
    return advanceTarget(targetSessionId);
  };

  return {
    ...resultOperations(store, records, now),
    ...handOverOperations({ store, records, port, now, send }),
    async create(input) {
      const brief = trimmedBrief(input.brief);
      await assertPair(input, port);
      // Checked and inserted without awaiting between, so a double submit cannot send twice.
      const existing = store.getDelegationByRequest(input.clientRequestId);
      if (existing !== null) return existing;
      const delegation = newDelegation(input, brief, now());
      await records.add(delegation);
      await send(delegation.targetSessionId);
      return records.require(delegation.id);
    },
    get: (id) => store.getDelegation(id),
    list: (sessionId) =>
      store.listDelegations(sessionId === undefined ? { limit: 500 } : { sessionId, limit: 100 }),
    cancel(id) {
      const { targetSessionId } = records.require(id);
      return lanes.run(targetSessionId, async () => {
        const before = records.require(id);
        if (!isOpenDelegation(before.state)) return before;
        // Cancelling is the person's own act, so there is nothing to tell the source chat.
        const canceled = await records.apply(id, 'cancel', { consumedAt: now() });
        await interruptTurnOf(before, port);
        return canceled;
      });
    },
    subscribe: records.subscribe,
    async recover() {
      if (openFor(null).length === 0) return;
      listen();
      await advanceAll(null);
    },
    async close() {
      closed = true;
      records.close();
      await unsubscribe?.();
      await lanes.drain();
    },
  };
}

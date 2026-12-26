/**
 * DIRECT — exercises `packages/coordination/src/recipes/swarm.ts`
 * (`runBlackboardSwarm`) with in-memory fake ports.
 *
 * State: `caseId` selects one swarm scenario; `caseHolds` records the evaluated
 * result of the real recipe.
 * Actions: `checkSwarmCase`.
 * Bounds: 5 literal scenarios over 1..2 tasks/workers, fixed fake participant/
 * state/journal/wait/run ports; `Date.now` pinned to 0.
 * Properties: creates an owned `swarm` run or attaches a coordinator; seeds
 * `swarm:task:<id>` entries when a state port exists; spawns `workerCount`
 * `swarm-worker` peers named `swarm-N` carrying the shared `channel:swarm-board`
 * in their brief, using the caller match when supplied or capabilities + cost
 * tier otherwise; waits on `participant.settled` for workers until every worker
 * is terminal; collects `swarm:claim:<task>` values into claim keys; closes an
 * owned run `failed` when any worker is non-completed, `completed` otherwise;
 * timed-out wait throws and cleanup cancels every non-terminal worker with
 * cascade and closes an owned run failed; returned channel/workers/claims match
 * the final snapshots.
 * Exclusions: real catalog matching/spawn, state CAS version conflicts, mailbox
 * notices, journal wait timing/fiber clocks, error text beyond timeout message,
 * task content beyond seeded values.
 * @covers packages/coordination/src/recipes/swarm.ts
 */
import { runBlackboardSwarm } from '../src/recipes/swarm.ts';
import type { RecipePorts } from '../src/recipes/types.ts';
import type {
  CatalogMatchInput,
  CoordRun,
  CoordStateEntry,
  Participant,
  ParticipantId,
} from '../src/types.ts';

// Pin the host clock so deadlines are deterministic in TLC.
Date.now = () => 0;

type CaseId =
  | 'owned_completed_with_claims'
  | 'attach_custom_match_failed_worker'
  | 'wait_then_settle'
  | 'timeout_cleanup'
  | 'question_interrupt_cleanup';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

const participant = (id: string, rootId: string, name: string, state: Participant['state']): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: rootId as ParticipantId,
  parentId: rootId as ParticipantId,
  depth: 1,
  role: 'swarm-worker',
  name,
  sessionId: `s_${id}`,
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state,
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
});

const evaluate = async (id: CaseId): Promise<boolean> => {
  const withRuns = id !== 'attach_custom_match_failed_worker';
  const withState = id !== 'attach_custom_match_failed_worker';
  const tasks =
    id === 'attach_custom_match_failed_worker' ||
    id === 'timeout_cleanup' ||
    id === 'question_interrupt_cleanup'
      ? [{ id: 't1', description: 'Task one' }]
      : [
          { id: 't1', description: 'Task one' },
          { id: 't2', description: 'Task two' },
        ];
  const workerCount = tasks.length;
  const rootId = withRuns ? 'run_sw' : 'root_attach';
  const customMatch: CatalogMatchInput | undefined =
    id === 'attach_custom_match_failed_worker'
      ? { capabilities: ['custom'], maxCostTier: 'economy', preferredCostTier: 'free' }
      : undefined;

  const spawned: Participant[] = [];
  const current = new Map<string, Participant>();
  const spawnInputs: Array<Record<string, unknown>> = [];
  const statePuts: Array<{ readonly rootId: string; readonly key: string; readonly value: unknown }> = [];
  const stateLists: Array<{ readonly rootId: string; readonly prefix: string | undefined }> = [];
  const waits: Array<Record<string, unknown>> = [];
  const canceled: Array<{ readonly id: string; readonly reason: string; readonly cascade: boolean }> = [];
  const closed: Array<{ readonly id: string; readonly state: string }> = [];
  let attachCalls = 0;
  let createCalls = 0;
  let createKind = '';
  let createTitle = '';
  let createdDeadlineAt: number | null | undefined;
  let journalHeads = 0;
  let waitCalls = 0;

  const initialWorkerState = (): Participant['state'] => {
    if (id === 'owned_completed_with_claims') return 'completed';
    if (id === 'attach_custom_match_failed_worker') return 'failed';
    return 'running';
  };

  const ports = {
    ...(withRuns
      ? {
          runs: {
            async create(createInput: {
              readonly cwd: string;
              readonly kind: string;
              readonly title: string;
              readonly deadlineAt?: number | null;
            }) {
              createCalls += 1;
              createKind = createInput.kind;
              createTitle = createInput.title;
              createdDeadlineAt = createInput.deadlineAt;
              return {
                id: rootId as ParticipantId,
                originSessionId: null,
                cwd: createInput.cwd,
                kind: createInput.kind,
                title: createInput.title,
                state: 'active',
                deadlineAt: null,
                createdAt: 1,
                updatedAt: 1,
              } as CoordRun;
            },
            async close(closeId: ParticipantId, state?: string) {
              closed.push({ id: closeId, state: state ?? '' });
              return {} as never;
            },
            get: async () => null,
            list: async () => [],
            update: async () => ({}) as never,
          },
        }
      : {}),
    ...(withState
      ? {
          state: {
            async put(putRoot: ParticipantId, key: string, value: unknown) {
              statePuts.push({ rootId: putRoot, key, value });
              return {} as never;
            },
            async get() {
              return null;
            },
            async list(listRoot: ParticipantId, opts?: { readonly prefix?: string }) {
              stateLists.push({ rootId: listRoot, prefix: opts?.prefix });
              if (id === 'wait_then_settle') return [] as CoordStateEntry[];
              return [
                {
                  rootId: listRoot,
                  key: 'swarm:claim:t1',
                  value: { owner: 'w1' },
                  version: 1,
                } as CoordStateEntry,
                {
                  rootId: listRoot,
                  key: 'swarm:claim:t2',
                  value: { owner: 'w2' },
                  version: 1,
                } as CoordStateEntry,
              ];
            },
            async delete() {
              return true;
            },
          },
        }
      : {}),
    participants: {
      async attach() {
        attachCalls += 1;
        return participant(rootId, rootId, 'root', 'running');
      },
      async spawn(spawnInput: Record<string, unknown>) {
        spawnInputs.push(spawnInput);
        const index = spawned.length + 1;
        const name = String(spawnInput['name']);
        const p = participant(
          `w${index}`,
          String(spawnInput['rootId'] ?? rootId),
          name,
          initialWorkerState(),
        );
        spawned.push(p);
        current.set(p.id, p);
        return p;
      },
      async get(pid: ParticipantId) {
        return current.get(pid) ?? null;
      },
      async list(filter?: { readonly rootId?: ParticipantId }) {
        const all = [...current.values()];
        if (filter?.rootId !== undefined) return all.filter((p) => p.rootId === filter.rootId);
        return all;
      },
      async prompt() {},
      async cancel(pid: ParticipantId, reason?: string, cancelOpts?: { readonly cascade?: boolean }) {
        canceled.push({ id: pid, reason: reason ?? '', cascade: cancelOpts?.cascade === true });
        const existing = current.get(pid);
        if (existing !== undefined) current.set(pid, { ...existing, state: 'cancelled' });
      },
    },
    catalog: {
      async recommend() {
        return {} as never;
      },
    },
    mailbox: {
      async send() {
        return {} as never;
      },
      async reply() {
        return {} as never;
      },
      async get() {
        if (id !== 'question_interrupt_cleanup') return null;
        return {
          id: 'msg_q',
          seq: 1,
          from: 'agent:w1',
          to: 'agent:run_sw',
          kind: 'question',
          status: 'pending',
          body: 'Proceed?',
          createdAt: 1,
          resolvedAt: null,
        } as never;
      },
      async inbox() {
        return [];
      },
      async ack() {
        return 0;
      },
      async waitForMessage() {
        return null;
      },
      async expire() {},
    },
    journal: {
      async head() {
        journalHeads += 1;
        return journalHeads;
      },
      async append() {
        return {} as never;
      },
      async read() {
        return { headSeq: 0, events: [], truncated: false };
      },
      async wait() {
        return { settled: false, headSeq: journalHeads, events: [], truncated: false };
      },
      subscribe() {
        return () => {};
      },
    },
    wait: {
      async wait(waitInput: Record<string, unknown>) {
        waitCalls += 1;
        waits.push(waitInput);
        if (id === 'wait_then_settle') {
          for (const worker of current.values()) {
            current.set(worker.id, { ...worker, state: 'completed' });
          }
          return { settled: true, headSeq: journalHeads + 10, events: [], truncated: false };
        }
        if (id === 'question_interrupt_cleanup') {
          return {
            settled: true,
            headSeq: journalHeads + 1,
            events: [
              {
                seq: journalHeads + 1,
                type: 'message.question',
                rootId,
                subjectId: 'agent:w1',
                data: { messageId: 'msg_q' },
                ts: 1,
              },
            ],
            truncated: false,
          };
        }
        if (id === 'attach_custom_match_failed_worker') {
          return { settled: true, headSeq: journalHeads, events: [], truncated: false };
        }
        return { settled: false, headSeq: journalHeads, events: [], truncated: false };
      },
    },
  } as unknown as RecipePorts;

  let threw = '';
  let result: Awaited<ReturnType<typeof runBlackboardSwarm>> | null = null;
  try {
    result = await runBlackboardSwarm(ports, {
      cwd: '/work',
      tasks,
      workerCount,
      capabilities: ['work'],
      ...(customMatch !== undefined ? { match: customMatch } : {}),
    });
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }

  if (id === 'owned_completed_with_claims') {
    if (threw !== '' || result === null) return false;
    if (
      createCalls !== 1 ||
      attachCalls !== 0 ||
      createKind !== 'swarm' ||
      createTitle !== 'Swarm (2 tasks)' ||
      createdDeadlineAt !== 10_000
    ) {
      return false;
    }
    if (result.rootId !== rootId) return false;
    if (result.channel !== 'channel:swarm-board') return false;
    if (spawnInputs.length !== 2) return false;
    for (const spawnInput of spawnInputs) {
      if (spawnInput['role'] !== 'swarm-worker') return false;
      if (!String(spawnInput['brief']).includes('channel:swarm-board')) return false;
      if (!String(spawnInput['brief']).includes('agent_state')) return false;
      if (!String(spawnInput['brief']).includes('agent_channel')) return false;
      if (spawnInput['maxCostTier'] !== undefined) return false;
      const match = spawnInput['match'] as CatalogMatchInput | undefined;
      if (match === undefined || match.capabilities.length !== 1 || match.capabilities[0] !== 'work') {
        return false;
      }
    }
    if (spawnInputs[0]?.['name'] !== 'swarm-1' || spawnInputs[1]?.['name'] !== 'swarm-2') return false;
    if (statePuts.length !== 2) return false;
    if (statePuts[0]?.key !== 'swarm:task:t1' || statePuts[1]?.key !== 'swarm:task:t2') return false;
    if (stateLists.length !== 1 || stateLists[0]?.prefix !== 'swarm:claim:') return false;
    if (waits.length !== 0 || journalHeads !== 1) return false;
    if (closed.length !== 1 || closed[0]?.state !== 'completed') return false;
    if (canceled.length !== 0) return false;
    if (result.workers.length !== 2) return false;
    if (result.claims['t1'] === undefined || result.claims['t2'] === undefined) return false;
    const claim1 = result.claims['t1'] as { owner?: string };
    if (claim1.owner !== 'w1') return false;
    return true;
  }
  if (id === 'attach_custom_match_failed_worker') {
    if (threw !== '' || result === null) return false;
    if (createCalls !== 0 || attachCalls !== 1) return false;
    if (result.rootId !== rootId) return false;
    if (statePuts.length !== 0 || stateLists.length !== 0) return false;
    if (spawnInputs.length !== 1) return false;
    const match = spawnInputs[0]?.['match'] as CatalogMatchInput | undefined;
    if (match === undefined || match.capabilities[0] !== 'custom') return false;
    if (match.maxCostTier !== 'economy' || match.preferredCostTier !== 'free') return false;
    if (closed.length !== 0 || canceled.length !== 0) return false;
    if (result.workers.length !== 1) return false;
    if (result.workers[0]?.state !== 'failed') return false;
    if (Object.keys(result.claims).length !== 0) return false;
    return true;
  }
  if (id === 'wait_then_settle') {
    if (threw !== '' || result === null) return false;
    if (waitCalls !== 1) return false;
    if (waits[0]?.['rootId'] !== rootId) return false;
    if (waits[0]?.['mode'] !== 'any') return false;
    const subjectIds = waits[0]?.['subjectIds'] as readonly string[] | undefined;
    if (subjectIds === undefined || subjectIds.length !== 2) return false;
    if (result.workers.length !== 2) return false;
    if (result.workers.some((w) => w.state !== 'completed')) return false;
    if (closed.length !== 1 || closed[0]?.state !== 'completed') return false;
    if (Object.keys(result.claims).length !== 0) return false;
    return true;
  }
  if (id === 'question_interrupt_cleanup') {
    if (!threw.includes("recipe wait interrupted by unanswered question 'msg_q'") || result !== null) {
      return false;
    }
    if (createCalls !== 1 || createdDeadlineAt !== 10_000) return false;
    if (waitCalls !== 1) return false;
    if (
      (waits[0]?.['interruptTypes'] as readonly string[] | undefined)?.join(',') !==
      'message.question,attention.escalated'
    ) {
      return false;
    }
    if (canceled.length !== 1) return false;
    if (canceled[0]?.id !== 'w1' || canceled[0]?.reason !== 'swarm_aborted' || canceled[0]?.cascade !== true)
      return false;
    if (closed.length !== 1 || closed[0]?.state !== 'failed') return false;
    return true;
  }
  if (threw !== 'swarm timed out waiting for workers' || result !== null) return false;
  if (waitCalls !== 1) return false;
  if (canceled.length !== 1) return false;
  if (canceled[0]?.reason !== 'swarm_aborted' || canceled[0]?.cascade !== true) return false;
  if (closed.length !== 1 || closed[0]?.state !== 'failed') return false;
  return true;
};

export const checkSwarmCase = async (id: CaseId) => {
  caseId = id;
  caseHolds = await evaluate(id);
};

export const swarmCasesHold = () => caseId === 'none' || caseHolds;

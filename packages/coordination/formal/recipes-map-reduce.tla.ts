/**
 * DIRECT — exercises `packages/coordination/src/recipes/map-reduce.ts`
 * (`runMapReduce`) with in-memory fake ports.
 *
 * State: `caseId` selects one map-reduce scenario; `caseHolds` records the
 * evaluated result of the real recipe.
 * Actions: `checkMapReduceCase`.
 * Bounds: 5 literal scenarios over 1..2 shards, one reducer, fixed fake
 * participant/journal/wait/run ports; `Date.now` pinned to 0.
 * Properties: creates an owned run (`map-reduce`) when a run port exists or
 * attaches a coordinator otherwise; spawns one mapper per shard with
 * role/name/brief carrying `mr:shard:<id>` key and resolved caps; spawns one
 * reducer depending on every mapper with `onDepFailure: 'fail'` and brief
 * built from shard keys; polls the reducer, waits on
 * `participant.settled` for the reducer when non-terminal, closes an owned run
 * `completed` when the reducer succeeded or `failed` otherwise; returns fresh
 * mapper+reducer snapshots; a timed-out wait throws and cleanup cancels every
 * non-terminal spawned participant with cascade and closes an owned run failed;
 * waits interrupt on asks, unanswered questions fail fast with cleanup, and
 * owned runs receive the resolved `deadlineAt`.
 * Exclusions: real catalog matching/spawn, workspace/state store, journal wait
 * timing/fiber clocks, real error text beyond timeout message, shards beyond
 * two, brief content beyond shard key.
 * @covers packages/coordination/src/recipes/map-reduce.ts
 */
import { runMapReduce } from '../src/recipes/map-reduce.ts';
import type { RecipePorts } from '../src/recipes/types.ts';
import type { CoordRun, Participant, ParticipantId } from '../src/types.ts';

// Pin the host clock so deadlines are deterministic in TLC.
Date.now = () => 0;

type CaseId =
  | 'owned_run_completed'
  | 'attach_failed_reducer'
  | 'wait_then_completed'
  | 'timeout_cleanup'
  | 'question_interrupt_cleanup';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

const participant = (
  id: string,
  rootId: string,
  role: string,
  name: string,
  state: Participant['state'],
): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: rootId as ParticipantId,
  parentId: rootId as ParticipantId,
  depth: 1,
  role,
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
  const withRuns = id !== 'attach_failed_reducer';
  const shardCount =
    id === 'attach_failed_reducer' || id === 'timeout_cleanup' || id === 'question_interrupt_cleanup' ? 1 : 2;
  const shards = [
    { id: 'a', brief: 'Map shard A' },
    { id: 'b', brief: 'Map shard B' },
  ].slice(0, shardCount);
  const rootId = withRuns ? 'run_mr' : 'root_attach';

  const spawned: Participant[] = [];
  const current = new Map<string, Participant>();
  const spawnInputs: Array<Record<string, unknown>> = [];
  const waits: Array<Record<string, unknown>> = [];
  const canceled: Array<{ readonly id: string; readonly reason: string; readonly cascade: boolean }> = [];
  const closed: Array<{ readonly id: string; readonly state: string }> = [];
  const reducerBriefKeys: Array<readonly string[]> = [];
  let attachCalls = 0;
  let createCalls = 0;
  let journalHeads = 0;
  let waitCalls = 0;
  let createdDeadlineAt: number | null | undefined;

  const initialState = (): Participant['state'] => {
    if (id === 'owned_run_completed') return 'completed';
    if (id === 'attach_failed_reducer') return 'failed';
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
    participants: {
      async attach() {
        attachCalls += 1;
        return participant(rootId, rootId, 'coordinator', 'root', 'running');
      },
      async spawn(spawnInput: Record<string, unknown>) {
        spawnInputs.push(spawnInput);
        const role = String(spawnInput['role']);
        const name = String(spawnInput['name']);
        const pid = role === 'reducer' ? 'reducer' : `m_${name}`;
        const p = participant(pid, String(spawnInput['rootId'] ?? rootId), role, name, initialState());
        spawned.push(p);
        current.set(p.id, p);
        return p;
      },
      async get(pid: ParticipantId) {
        return current.get(pid) ?? null;
      },
      async list() {
        return [...current.values()];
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
          from: 'agent:m_map-a',
          to: 'agent:run_mr',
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
        if (id === 'wait_then_completed') {
          const reducer = current.get('reducer' as ParticipantId);
          if (reducer !== undefined) current.set(reducer.id, { ...reducer, state: 'completed' });
          return { settled: true, headSeq: journalHeads, events: [], truncated: false };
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
                subjectId: 'agent:m_map-a',
                data: { messageId: 'msg_q' },
                ts: 1,
              },
            ],
            truncated: false,
          };
        }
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
        if (id === 'wait_then_completed') {
          const reducer = current.get('reducer' as ParticipantId);
          if (reducer !== undefined) current.set(reducer.id, { ...reducer, state: 'completed' });
          return { settled: true, headSeq: journalHeads, events: [], truncated: false };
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
                subjectId: 'agent:m_map-a',
                data: { messageId: 'msg_q' },
                ts: 1,
              },
            ],
            truncated: false,
          };
        }
        return { settled: false, headSeq: journalHeads, events: [], truncated: false };
      },
    },
  } as unknown as RecipePorts;

  let threw = '';
  let result: Awaited<ReturnType<typeof runMapReduce>> | null = null;
  try {
    result = await runMapReduce(ports, {
      cwd: '/work',
      shards,
      mapperCapabilities: ['map'],
      reducerCapabilities: ['reduce'],
      reducerBrief: (keys) => {
        const snapshot = [...keys];
        reducerBriefKeys.push(snapshot);
        return `reduce ${snapshot.join('|')}`;
      },
    });
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }

  if (id === 'owned_run_completed') {
    if (threw !== '' || result === null) return false;
    if (createCalls !== 1 || attachCalls !== 0) return false;
    if (createdDeadlineAt !== 10_000) return false;
    if (result.rootId !== rootId) return false;
    if (spawnInputs.length !== 3) return false;
    if (spawnInputs[0]?.['role'] !== 'mapper' || spawnInputs[0]?.['name'] !== 'map-a') return false;
    if (!String(spawnInputs[0]?.['brief']).includes('mr:shard:a')) return false;
    if (!String(spawnInputs[0]?.['brief']).includes('agent_state')) return false;
    if (spawnInputs[1]?.['name'] !== 'map-b') return false;
    if (!String(spawnInputs[1]?.['brief']).includes('mr:shard:b')) return false;
    if (spawnInputs[2]?.['role'] !== 'reducer' || spawnInputs[2]?.['name'] !== 'reducer') return false;
    const deps = spawnInputs[2]?.['dependsOn'] as readonly string[] | undefined;
    if (deps === undefined || deps.length !== 2 || deps[0] !== 'm_map-a' || deps[1] !== 'm_map-b')
      return false;
    if (spawnInputs[2]?.['onDepFailure'] !== 'fail') return false;
    if (spawnInputs[2]?.['brief'] !== 'reduce mr:shard:a|mr:shard:b') return false;
    if (reducerBriefKeys.length !== 1 || reducerBriefKeys[0]?.length !== 2) return false;
    if (journalHeads !== 1 || waitCalls !== 0) return false;
    if (closed.length !== 1 || closed[0]?.id !== rootId || closed[0]?.state !== 'completed') return false;
    if (canceled.length !== 0) return false;
    if (
      result.mappers.length !== 2 ||
      result.reducer.id !== 'reducer' ||
      result.reducer.state !== 'completed'
    ) {
      return false;
    }
    return true;
  }
  if (id === 'attach_failed_reducer') {
    if (threw !== '' || result === null) return false;
    if (createCalls !== 0 || attachCalls !== 1) return false;
    if (result.rootId !== rootId) return false;
    if (spawnInputs.length !== 2) return false;
    if (waitCalls !== 0 || journalHeads !== 1) return false;
    if (closed.length !== 0 || canceled.length !== 0) return false;
    if (result.reducer.state !== 'failed' || result.mappers.length !== 1) return false;
    return true;
  }
  if (id === 'wait_then_completed') {
    if (threw !== '' || result === null) return false;
    if (waitCalls !== 1) return false;
    if (waits[0]?.['rootId'] !== rootId || waits[0]?.['subjectId'] !== 'reducer') return false;
    if (journalHeads !== 1) return false;
    if (closed.length !== 1 || closed[0]?.state !== 'completed') return false;
    if (result.reducer.state !== 'completed') return false;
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
    if (canceled.length !== 2) return false;
    if (canceled.some((c) => c.reason !== 'map-reduce_aborted' || c.cascade !== true)) return false;
    if (closed.length !== 1 || closed[0]?.id !== rootId || closed[0]?.state !== 'failed') return false;
    return true;
  }
  if (threw !== 'map-reduce timed out waiting for reducer' || result !== null) return false;
  if (waitCalls !== 1) return false;
  if (canceled.length !== 2) return false;
  if (canceled.some((c) => c.reason !== 'map-reduce_aborted' || c.cascade !== true)) return false;
  if (closed.length !== 1 || closed[0]?.id !== rootId || closed[0]?.state !== 'failed') return false;
  return true;
};

export const checkMapReduceCase = async (id: CaseId) => {
  caseId = id;
  caseHolds = await evaluate(id);
};

export const mapReduceCasesHold = () => caseId === 'none' || caseHolds;

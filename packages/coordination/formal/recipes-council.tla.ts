/**
 * DIRECT — exercises `runCouncil` from the recipe public barrel
 * `packages/coordination/src/recipes/index.ts` (implementation in
 * `packages/coordination/src/recipes/council.ts`) with in-memory fake ports.
 * The barrel is loaded directly and its exports are exercised, covering both
 * `recipes/index.ts` and `recipes/council.ts`.
 *
 * State: `caseId` selects one council scenario; `caseHolds` records the
 * evaluated result of the real recipe.
 * Actions: `checkCouncilCase`.
 * Bounds: 6 literal scenarios over <=2 peers, 1..2 rounds (default 2), fixed
 * fake catalog/mailbox/journal/state ports.
 * Properties: council creates its own run when a run port exists or attaches a
 * coordinator otherwise; selects peerCount distinct catalog profiles by
 * accumulating `excludeProfiles` under the requested/default cost tier; spawns
 * named `council-peer-N` peers with `autoSettle: explicit_only`; prompts every
 * peer once per round (default 2 rounds) and completes a round only when each
 * peer is waiting with the expected turn count or terminal; records per-round
 * state with the channel message count when a state port exists; optionally
 * cancels non-terminal peers and closes an owned run `completed`; failed spawn
 * or timed-out wait triggers cleanup cancelling active peers with cascade and
 * closing an owned run `failed`; wait requests always carry
 * `interruptTypes: COORD_ASK_EVENT_TYPES`, an unanswered question during a wait
 * fails fast and cleans up, and owned runs receive the resolved `deadlineAt`;
 * returns the final peer list with thread/channel shapes.
 * Exclusions: real catalog ranking/store, participant spawn/prompt runtime,
 * journal wait timing, Date.now wall-clock values, error text beyond scenario
 * message propagation, real channel mailbox contents.
 * @covers packages/coordination/src/recipes/council.ts packages/coordination/src/recipes/index.ts
 */
import * as recipes from '../src/recipes/index.ts';
import type { RecipePorts } from '../src/recipes/types.ts';

// Pin the host clock so thread/deadline timestamps are deterministic in TLC.
Date.now = () => 0;

import type {
  CatalogMatchInput,
  CoordMessage,
  CoordRun,
  Participant,
  ParticipantId,
  ResolvedCatalogEntry,
  WaitInput,
} from '../src/types.ts';

type CaseId =
  | 'attach_two_rounds_state'
  | 'owned_run_settle_peers'
  | 'spawn_error_cleanup'
  | 'round_timeout_cleanup'
  | 'round_peer_failure_cleanup'
  | 'question_interrupt_cleanup';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

const participant = (
  id: string,
  rootId: string,
  role: string,
  name: string,
  state: Participant['state'],
  turnCount: number,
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
  turnCount,
  createdAt: 1,
  updatedAt: 1,
});

const evaluate = async (id: CaseId): Promise<boolean> => {
  const withRuns = id !== 'attach_two_rounds_state';
  const peerCount = id === 'owned_run_settle_peers' || id === 'question_interrupt_cleanup' ? 1 : 2;
  const rounds = id === 'owned_run_settle_peers' || id === 'question_interrupt_cleanup' ? 1 : undefined;
  const settle = id === 'owned_run_settle_peers';
  const maxCostTier: 'economy' | undefined = id === 'owned_run_settle_peers' ? 'economy' : undefined;

  const input = {
    cwd: '/work',
    topic: 'API design',
    capabilities: ['council'],
    peerCount,
    ...(rounds !== undefined ? { rounds } : {}),
    ...(maxCostTier !== undefined ? { maxCostTier } : {}),
    ...(settle ? { settlePeersOnExit: true } : {}),
  } as const;

  const rootId = withRuns ? 'run_council' : 'root_attach';
  const spawned: Participant[] = [];
  const peers = new Map<string, Participant>();
  const recommendMatches: CatalogMatchInput[] = [];
  const spawnInputs: Array<Record<string, unknown>> = [];
  const prompts: Array<{ readonly id: string; readonly text: string }> = [];
  const statePuts: Array<{ readonly rootId: string; readonly key: string; readonly value: unknown }> = [];
  const canceled: Array<{ readonly id: string; readonly reason: string; readonly cascade: boolean }> = [];
  const closed: Array<{ readonly id: string; readonly state: string }> = [];
  let attachCalls = 0;
  let createCalls = 0;
  let journalHeads = 0;
  let recommendCalls = 0;
  let createdDeadlineAt: number | null | undefined;
  const waits: Array<WaitInput> = [];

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
              if (createInput.kind !== 'council') throw new Error('wrong run kind');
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
    state:
      id === 'spawn_error_cleanup' || id === 'round_timeout_cleanup' || id === 'owned_run_settle_peers'
        ? undefined
        : {
            async put(putRoot: ParticipantId, key: string, value: unknown) {
              statePuts.push({ rootId: putRoot, key, value });
              return {} as never;
            },
            async get() {
              return null;
            },
            async list() {
              return [];
            },
            async delete() {
              return true;
            },
          },
    participants: {
      async attach() {
        attachCalls += 1;
        return participant(rootId, rootId, 'coordinator', 'root', 'running', 0);
      },
      async spawn(spawnInput: Record<string, unknown>) {
        spawnInputs.push(spawnInput);
        const index = spawned.length + 1;
        if (id === 'spawn_error_cleanup' && index === 2) throw new Error('catalog unavailable');
        const p = participant(
          `p${index}`,
          String(spawnInput['rootId'] ?? rootId),
          String(spawnInput['role'] ?? 'peer'),
          String(spawnInput['name'] ?? `peer-${index}`),
          'running',
          0,
        );
        spawned.push(p);
        peers.set(p.id, p);
        return p;
      },
      async get(pid: ParticipantId) {
        return peers.get(pid) ?? null;
      },
      async list(filter?: { readonly rootId?: ParticipantId }) {
        const all = [...peers.values()];
        if (filter?.rootId !== undefined) return all.filter((p) => p.rootId === filter.rootId);
        return all;
      },
      async prompt(pid: ParticipantId, text: string, opts?: { readonly onBusy?: string }) {
        prompts.push({ id: pid, text });
        if (opts?.onBusy !== 'queue') return;
        const current = peers.get(pid);
        if (current === undefined) return;
        if (id === 'round_peer_failure_cleanup') {
          peers.set(
            pid,
            pid === 'p2'
              ? { ...current, state: 'failed' }
              : { ...current, state: 'waiting', turnCount: current.turnCount + 1 },
          );
          return;
        }
        if (id !== 'round_timeout_cleanup' && id !== 'question_interrupt_cleanup') {
          peers.set(pid, { ...current, state: 'waiting', turnCount: current.turnCount + 1 });
        }
      },
      async cancel(pid: ParticipantId, reason?: string, cancelOpts?: { readonly cascade?: boolean }) {
        canceled.push({ id: pid, reason: reason ?? '', cascade: cancelOpts?.cascade === true });
        const current = peers.get(pid);
        if (current !== undefined) peers.set(pid, { ...current, state: 'cancelled' });
      },
    },
    catalog: {
      async recommend(match: CatalogMatchInput) {
        recommendCalls += 1;
        recommendMatches.push({
          ...match,
          excludeProfiles: [...(match.excludeProfiles ?? [])],
        });
        if (id === 'spawn_error_cleanup' && recommendCalls === 2) throw new Error('catalog unavailable');
        const excluded = match.excludeProfiles ?? [];
        return { id: `profile-${excluded.length + 1}` } as ResolvedCatalogEntry;
      },
    },
    mailbox: {
      async inbox() {
        return [{ id: 'm1' }, { id: 'm2' }] as CoordMessage[];
      },
      async send() {
        return {} as CoordMessage;
      },
      async reply() {
        return {} as CoordMessage;
      },
      async get() {
        if (id !== 'question_interrupt_cleanup') return null;
        return {
          id: 'msg_q',
          seq: 1,
          from: 'agent:p1',
          to: 'agent:root',
          kind: 'question',
          status: 'pending',
          body: 'Proceed?',
          createdAt: 1,
          resolvedAt: null,
        } as CoordMessage;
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
        return {
          settled: id !== 'round_timeout_cleanup',
          headSeq: id === 'question_interrupt_cleanup' ? 5 : 1,
          events:
            id === 'question_interrupt_cleanup'
              ? [
                  {
                    seq: 5,
                    type: 'message.question',
                    rootId,
                    subjectId: 'agent:p1',
                    data: { messageId: 'msg_q' },
                    ts: 1,
                  },
                ]
              : [],
          truncated: false,
        };
      },
      subscribe() {
        return () => {};
      },
    },
    wait: {
      async wait(waitInput?: WaitInput) {
        if (waitInput !== undefined) waits.push(waitInput);
        return {
          settled: id !== 'round_timeout_cleanup',
          headSeq: id === 'question_interrupt_cleanup' ? 5 : 1,
          events:
            id === 'question_interrupt_cleanup'
              ? [
                  {
                    seq: 5,
                    type: 'message.question',
                    rootId,
                    subjectId: 'agent:p1',
                    data: { messageId: 'msg_q' },
                    ts: 1,
                  },
                ]
              : [],
          truncated: false,
        };
      },
    },
  } as unknown as RecipePorts;

  let threw = '';
  let result: Awaited<ReturnType<typeof recipes.runCouncil>> | null = null;
  try {
    result = await recipes.runCouncil(ports, input);
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }

  if (id === 'attach_two_rounds_state') {
    if (threw !== '' || result === null) return false;
    if (createCalls !== 0 || attachCalls !== 1) return false;
    if (result.rootId !== rootId) return false;
    if (!result.threadId.startsWith('council_')) return false;
    if (result.channel !== `channel:council-${result.threadId}`) return false;
    if (result.peers.length !== 2) return false;
    if (spawned.length !== 2) return false;
    if (spawnInputs.length !== 2) return false;
    for (const spawnInput of spawnInputs) {
      if (spawnInput['autoSettle'] !== 'explicit_only') return false;
      if (spawnInput['maxCostTier'] !== undefined) return false;
      if (spawnInput['role'] === undefined || !String(spawnInput['role']).startsWith('council-peer-'))
        return false;
      if (!String(spawnInput['brief']).includes('Council topic: API design')) return false;
      if (!String(spawnInput['brief']).includes('agent_channel')) return false;
    }
    if (recommendMatches.length !== 2) return false;
    if (recommendMatches[0]?.maxCostTier !== 'standard') return false;
    if ((recommendMatches[0]?.excludeProfiles ?? []).length !== 0) return false;
    const ex1 = recommendMatches[1]?.excludeProfiles ?? [];
    if (ex1.length !== 1 || ex1[0] !== 'profile-1') return false;
    if (prompts.length !== 4) return false;
    if (!prompts[0]?.text.includes('Round 1/2')) return false;
    if (!prompts[0]?.text.includes('agent_channel')) return false;
    if (!prompts[2]?.text.includes('Round 2/2')) return false;
    if (journalHeads !== 2) return false;
    if (statePuts.length !== 2) return false;
    if (statePuts[0]?.key !== 'council:round:1' || statePuts[1]?.key !== 'council:round:2') return false;
    const value1 = statePuts[0]?.value as { round?: number; messageCount?: number; peers?: unknown[] };
    if (value1.round !== 1 || value1.messageCount !== 2 || value1.peers?.length !== 2) return false;
    if (canceled.length !== 0 || closed.length !== 0) return false;
    if (result.peers.some((p) => p.turnCount !== 2)) return false;
    return true;
  }
  if (id === 'owned_run_settle_peers') {
    if (threw !== '' || result === null) return false;
    if (createCalls !== 1 || attachCalls !== 0) return false;
    if (createdDeadlineAt !== 10_000) return false;
    if (result.rootId !== rootId) return false;
    if (spawnInputs.length !== 1) return false;
    if (spawnInputs[0]?.['maxCostTier'] !== 'economy') return false;
    if (recommendMatches[0]?.maxCostTier !== 'economy') return false;
    if (prompts.length !== 1) return false;
    if (journalHeads !== 1) return false;
    if (statePuts.length !== 0) return false;
    if (canceled.length !== 1) return false;
    if (
      canceled[0]?.id !== 'p1' ||
      canceled[0]?.reason !== 'council_finished' ||
      canceled[0]?.cascade !== false
    ) {
      return false;
    }
    if (closed.length !== 1 || closed[0]?.id !== rootId || closed[0]?.state !== 'completed') return false;
    if (result.peers.length !== 1 || result.peers[0]?.state !== 'cancelled') return false;
    return true;
  }
  if (id === 'spawn_error_cleanup') {
    if (threw !== 'catalog unavailable' || result !== null) return false;
    if (spawned.length !== 1) return false;
    if (canceled.length !== 1) return false;
    if (
      canceled[0]?.id !== 'p1' ||
      canceled[0]?.reason !== 'council_aborted' ||
      canceled[0]?.cascade !== true
    ) {
      return false;
    }
    if (closed.length !== 1 || closed[0]?.id !== rootId || closed[0]?.state !== 'failed') return false;
    if (prompts.length !== 0 || statePuts.length !== 0) return false;
    return true;
  }
  if (id === 'round_peer_failure_cleanup') {
    if (threw !== "council round 1 peer 'p2' ended failed" || result !== null) return false;
    if (spawned.length !== 2) return false;
    if (prompts.length !== 2) return false;
    if (canceled.length !== 1 || canceled[0]?.id !== 'p1') return false;
    if (canceled.some((c) => c.reason !== 'council_aborted' || c.cascade !== true)) return false;
    if (closed.length !== 1 || closed[0]?.state !== 'failed') return false;
    return true;
  }
  if (id === 'question_interrupt_cleanup') {
    if (!threw.includes("recipe wait interrupted by unanswered question 'msg_q'") || result !== null) {
      return false;
    }
    if (createCalls !== 1 || createdDeadlineAt !== 10_000) return false;
    if (spawned.length !== 1) return false;
    if (waits.length !== 1) return false;
    const interruptTypes = waits[0]?.interruptTypes ?? [];
    if (
      interruptTypes.length !== 2 ||
      interruptTypes[0] !== 'message.question' ||
      interruptTypes[1] !== 'attention.escalated'
    ) {
      return false;
    }
    if (canceled.length !== 1) return false;
    if (
      canceled[0]?.id !== 'p1' ||
      canceled[0]?.reason !== 'council_aborted' ||
      canceled[0]?.cascade !== true
    ) {
      return false;
    }
    if (closed.length !== 1 || closed[0]?.state !== 'failed') return false;
    return true;
  }
  if (threw !== 'council round 1 timed out' || result !== null) return false;
  if (spawned.length !== 2) return false;
  if (canceled.length !== 2) return false;
  if (canceled.some((c) => c.reason !== 'council_aborted' || c.cascade !== true)) return false;
  if (closed.length !== 1 || closed[0]?.state !== 'failed') return false;
  return true;
};

export const checkCouncilCase = async (id: CaseId) => {
  caseId = id;
  caseHolds = await evaluate(id);
};

export const councilCasesHold = () => caseId === 'none' || caseHolds;

export const recipeIndexExportsRecipeSurface = () =>
  typeof recipes.runCouncil === 'function' &&
  typeof recipes.runMapReduce === 'function' &&
  typeof recipes.runPairReview === 'function' &&
  typeof recipes.runBlackboardSwarm === 'function' &&
  typeof recipes.runOrchestrator === 'function' &&
  typeof recipes.runWorkflow === 'function';

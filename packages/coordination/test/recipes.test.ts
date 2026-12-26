import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  type CatalogPort,
  type CoordMessage,
  type CoordRun,
  type CreateRunInput,
  coordDbPath,
  createCoordService,
  type JournalPort,
  type MailboxPort,
  type Participant,
  type ParticipantId,
  type ParticipantPort,
  type RecipePorts,
  type RunPort,
  runBlackboardSwarm,
  runCouncil,
  runMapReduce,
  runOrchestrator,
  runPairReview,
  runWorkflow,
  type WaitInput,
  type WaitResult,
} from '../src/index.ts';

function makeRecipeAdapter(id: string) {
  return defineAdapter({
    id,
    name: `Adapter ${id}`,
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: id,
      version: '1.0.0',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    models: async () => [
      { id: 'm-econ', name: 'Economy' },
      { id: 'm-std', name: 'Standard' },
      { id: 'm-rev', name: 'Reviewer' },
    ],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: `nat_${id}`,
        async *send(turn): AsyncIterable<AgentEvent> {
          yield { type: 'text.delta', text: `Completed: ${turn.prompt.slice(0, 60)}` };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

function portsFrom(service: ReturnType<typeof createCoordService>): RecipePorts {
  return {
    participants: service.participants,
    catalog: service.catalog,
    mailbox: service.mailbox,
    journal: service.journal,
    wait: service.journal,
    workspace: service.workspace,
    attention: service.attention,
  };
}

test('recipes: orchestrator fan-out, council 3-peer multi-round, workflow resume, and pair-review', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-recipes-'));
  const stateDir = join(dir, 'state');
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Test\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: repo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeRecipeAdapter('synth-rec')],
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    settleDelayMs: 25,
  });

  try {
    await service.catalog.upsert({
      id: 'scout',
      title: 'Scout',
      adapterId: 'synth-rec',
      model: 'm-econ',
      costTier: 'economy',
      capabilities: ['explore', 'council'],
      goodFor: 'Exploration',
      priority: 3,
      enabled: true,
    });
    await service.catalog.upsert({
      id: 'coder',
      title: 'Coder',
      adapterId: 'synth-rec',
      model: 'm-std',
      costTier: 'standard',
      capabilities: ['implement', 'council'],
      goodFor: 'Implementation',
      priority: 2,
      enabled: true,
    });
    await service.catalog.upsert({
      id: 'reviewer',
      title: 'Reviewer',
      adapterId: 'synth-rec',
      model: 'm-rev',
      costTier: 'standard',
      capabilities: ['code-review', 'council'],
      goodFor: 'Code review',
      priority: 1,
      enabled: true,
    });

    const ports = portsFrom(service);

    // 1. Orchestrator fan-out
    const orch = await runOrchestrator(ports, {
      cwd: repo,
      tasks: [
        { role: 'scout', match: { capabilities: ['explore'] }, brief: 'Find files' },
        { role: 'coder', match: { capabilities: ['implement'] }, brief: 'Edit files' },
      ],
    });
    assert.equal(orch.participants.length, 2);
    assert.equal(orch.participants[0]?.costTier, 'economy');
    assert.equal(orch.participants[1]?.costTier, 'standard');

    // 2. Council (3 distinct profiles, multi-round)
    const council = await runCouncil(ports, {
      cwd: repo,
      topic: 'API design',
      capabilities: ['council'],
      peerCount: 3,
      rounds: 2,
    });
    assert.equal(council.peers.length, 3);
    assert.deepEqual(new Set(council.peers.map((p) => p.profileId)).size, 3);
    assert.ok(council.peers.every((p) => p.state === 'waiting' && p.turnCount >= 3));

    // 3. Workflow + journal resume
    const wf1 = await runWorkflow(ports, {
      cwd: repo,
      workflowId: 'wf_demo',
      rootId: orch.rootId,
      steps: [
        {
          id: 'step-1',
          role: 'scout',
          match: { capabilities: ['explore'] },
          buildBrief: () => 'Step 1 triage',
        },
      ],
    });
    assert.ok(wf1.outputs['step-1']);

    const wf2 = await runWorkflow(ports, {
      cwd: repo,
      workflowId: 'wf_demo',
      rootId: orch.rootId,
      steps: [
        {
          id: 'step-1',
          role: 'scout',
          match: { capabilities: ['explore'] },
          buildBrief: () => 'Should not re-run',
        },
        {
          id: 'step-2',
          role: 'coder',
          match: { capabilities: ['implement'] },
          buildBrief: (prior) => `Use prior: ${prior['step-1']}`,
        },
      ],
    });
    assert.deepEqual(wf2.resumedSteps, ['step-1']);
    assert.ok(wf2.outputs['step-2']);

    // 4. Pair/Review
    const pair = await runPairReview(ports, {
      cwd: repo,
      task: 'Implement feature X',
    });
    assert.equal(pair.coder.profileId, 'coder');
    assert.equal(pair.reviewer.profileId, 'reviewer');
    assert.equal(pair.coder.state, 'completed');
    assert.equal(pair.reviewer.state, 'completed');
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pair-review timeout cancels spawned participants and closes its run failed', async () => {
  const runId = 'run_pair_timeout' as ParticipantId;
  const coderId = 'p_pair_coder' as ParticipantId;
  const reviewerId = 'p_pair_reviewer' as ParticipantId;
  const run = { id: runId, state: 'active' } as CoordRun;
  const participant = (id: ParticipantId, role: string, state: Participant['state']): Participant =>
    ({
      id,
      address: `agent:${id}`,
      rootId: runId,
      parentId: runId,
      depth: 1,
      role,
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: '/workspace',
      state,
      turnCount: 0,
      createdAt: 0,
      updatedAt: 0,
    }) as Participant;

  const runCase = async (failAt: 'coder' | 'reviewer') => {
    const calls: string[] = [];
    const states = new Map<ParticipantId, Participant['state']>([
      [coderId, failAt === 'coder' ? 'running' : 'completed'],
      [reviewerId, 'running'],
    ]);
    const ports = {
      runs: {
        create: async () => {
          calls.push('run.create');
          return run;
        },
        close: async (id: ParticipantId, state: CoordRun['state']) => {
          calls.push(`run.close:${id}:${state}`);
          return { ...run, state };
        },
      },
      participants: {
        spawn: async (input: { role: string }) => {
          calls.push(`spawn:${input.role}`);
          if (input.role === 'implementer') {
            return participant(coderId, 'implementer', states.get(coderId) ?? 'running');
          }
          return participant(reviewerId, 'reviewer', states.get(reviewerId) ?? 'running');
        },
        get: async (id: ParticipantId) => {
          const state = states.get(id);
          return state === undefined ? null : participant(id, 'worker', state);
        },
        cancel: async (id: ParticipantId, reason?: string, opts?: { cascade?: boolean }) => {
          calls.push(`cancel:${id}:${reason ?? ''}:${opts?.cascade === true}`);
          states.set(id, 'cancelled');
        },
        prompt: async () => {},
      },
      journal: { head: async () => 0 },
      wait: {
        wait: async () => {
          throw new Error('timeout should fire before waiting');
        },
      },
      catalog: {},
      mailbox: {},
    } as unknown as RecipePorts;

    await assert.rejects(
      () => runPairReview(ports, { cwd: '/workspace', task: 'Pair task', timeoutMs: 0 }),
      failAt === 'coder' ? /pair-review coder round 1 timed out/ : /pair-review reviewer round 1 timed out/,
    );
    assert.deepEqual(calls, [
      'run.create',
      'spawn:implementer',
      ...(failAt === 'reviewer' ? ['spawn:reviewer'] : []),
      `cancel:${failAt === 'coder' ? coderId : reviewerId}:pair-review_aborted:true`,
      `run.close:${runId}:failed`,
    ]);
  };

  await runCase('coder');
  await runCase('reviewer');
});

test('workflow timeout cancels spawned participants and closes its run failed', async () => {
  const runId = 'run_wf_timeout' as ParticipantId;
  const participantId = 'p_wf_a' as ParticipantId;
  const run = { id: runId, state: 'active' } as CoordRun;
  const calls: string[] = [];
  const states = new Map<ParticipantId, Participant['state']>();
  const participant = (state: Participant['state']): Participant =>
    ({
      id: participantId,
      address: `agent:${participantId}`,
      rootId: runId,
      parentId: runId,
      depth: 1,
      role: 'worker',
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: '/workspace',
      state,
      turnCount: 0,
      createdAt: 0,
      updatedAt: 0,
    }) as Participant;

  const ports = {
    runs: {
      create: async () => {
        calls.push('run.create');
        return run;
      },
      close: async (id: ParticipantId, state: CoordRun['state']) => {
        calls.push(`run.close:${id}:${state}`);
        return { ...run, state };
      },
    },
    participants: {
      spawn: async (input: { name?: string }) => {
        calls.push(`spawn:${input.name ?? ''}`);
        states.set(participantId, 'running');
        return participant('running');
      },
      get: async (id: ParticipantId) => {
        const state = states.get(id);
        return state === undefined ? null : participant(state);
      },
      cancel: async (id: ParticipantId, reason?: string, opts?: { cascade?: boolean }) => {
        calls.push(`cancel:${id}:${reason ?? ''}:${opts?.cascade === true}`);
        states.set(id, 'cancelled');
      },
    },
    journal: { head: async () => 0, append: async () => {}, read: async () => ({ events: [] }) },
    wait: { wait: async () => ({ settled: false }) },
    catalog: {},
    mailbox: {},
  } as unknown as RecipePorts;

  await assert.rejects(
    () =>
      runWorkflow(ports, {
        cwd: '/workspace',
        workflowId: 'wf_timeout',
        timeoutMs: 0,
        steps: [{ id: 'a', role: 'worker', buildBrief: () => 'A' }],
      }),
    /workflow 'wf_timeout' timed out/,
  );
  assert.deepEqual(calls, [
    'run.create',
    'spawn:wf_timeout-a',
    `cancel:${participantId}:workflow_aborted:true`,
    `run.close:${runId}:failed`,
  ]);
});

test('orchestrator cleanup continues cancelling and closes the run when a participant lookup rejects', async () => {
  const runId = 'run_orch_cleanup' as ParticipantId;
  const p1Id = 'p_orch_1' as ParticipantId;
  const p2Id = 'p_orch_2' as ParticipantId;
  const run = { id: runId, state: 'active' } as CoordRun;
  const calls: string[] = [];
  const states = new Map<ParticipantId, Participant['state']>([
    [p1Id, 'running'],
    [p2Id, 'running'],
  ]);
  const participant = (id: ParticipantId, name: string, state: Participant['state']): Participant =>
    ({
      id,
      name,
      address: `agent:${id}`,
      rootId: runId,
      parentId: runId,
      depth: 1,
      role: name,
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: '/workspace',
      state,
      turnCount: 0,
      createdAt: 0,
      updatedAt: 0,
    }) as Participant;

  const ports = {
    runs: {
      create: async () => {
        calls.push('run.create');
        return run;
      },
      close: async (id: ParticipantId, state: CoordRun['state']) => {
        calls.push(`run.close:${id}:${state}`);
        return { ...run, state };
      },
    },
    participants: {
      spawn: async (input: { name?: string }) => {
        const name = input.name ?? 'task';
        calls.push(`spawn:${name}`);
        return participant(name === 'a' ? p1Id : p2Id, name, 'running');
      },
      list: async () => [
        participant(p1Id, 'a', states.get(p1Id) ?? 'running'),
        participant(p2Id, 'b', states.get(p2Id) ?? 'running'),
      ],
      get: async (id: ParticipantId) => {
        if (id === p1Id) throw new Error('lookup failed');
        const state = states.get(id);
        return state === undefined ? null : participant(id, 'b', state);
      },
      cancel: async (id: ParticipantId, reason?: string, opts?: { cascade?: boolean }) => {
        calls.push(`cancel:${id}:${reason ?? ''}:${opts?.cascade === true}`);
        states.set(id, 'cancelled');
      },
    },
    journal: { head: async () => 0 },
    wait: { wait: async () => ({ settled: false }) },
    catalog: {},
    mailbox: {},
  } as unknown as RecipePorts;

  await assert.rejects(
    () =>
      runOrchestrator(ports, {
        cwd: '/workspace',
        timeoutMs: 0,
        tasks: [
          { role: 'a', name: 'a', brief: 'A' },
          { role: 'b', name: 'b', brief: 'B' },
        ],
      }),
    /orchestrator timed out/,
  );
  assert.deepEqual(calls, [
    'run.create',
    'spawn:a',
    'spawn:b',
    `cancel:${p1Id}:orchestrator_aborted:true`,
    `cancel:${p2Id}:orchestrator_aborted:true`,
    `run.close:${runId}:failed`,
  ]);
});

test('council, map-reduce, and swarm timeout cleanup cancels participants and closes the run failed', async () => {
  const runId = 'run_recipe_timeout' as ParticipantId;
  const run = { id: runId, state: 'active' } as CoordRun;
  const participant = (id: string, role: string, state: Participant['state']): Participant =>
    ({
      id: id as ParticipantId,
      address: `agent:${id}`,
      rootId: runId,
      parentId: runId,
      depth: 1,
      role,
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: '/workspace',
      state,
      turnCount: 0,
      createdAt: 0,
      updatedAt: 0,
    }) as Participant;
  const makeRecorder = () => {
    const calls: string[] = [];
    const states = new Map<ParticipantId, Participant['state']>();
    const runs = {
      create: async () => {
        calls.push('create');
        return run;
      },
      close: async (_id: ParticipantId, state: CoordRun['state']) => {
        calls.push(`close:${state}`);
        return { ...run, state };
      },
    };
    const participants = {
      spawn: async (input: { role: string; name?: string }) => {
        const id = `p_${input.role}_${states.size + 1}`;
        states.set(id as ParticipantId, 'running');
        calls.push(`spawn:${id}`);
        return participant(id, input.role, 'running');
      },
      get: async (id: ParticipantId) => {
        const state = states.get(id);
        return state === undefined ? null : participant(id, 'worker', state);
      },
      cancel: async (id: ParticipantId) => {
        calls.push(`cancel:${id}`);
        states.set(id, 'cancelled');
      },
      prompt: async () => {},
      list: async () => [...states.entries()].map(([id, state]) => participant(id, 'worker', state)),
    };
    const journal = { head: async () => 0 };
    return { calls, states, runs, participants, journal };
  };

  const council = makeRecorder();
  await assert.rejects(
    () =>
      runCouncil(
        {
          runs: council.runs,
          participants: council.participants,
          catalog: { recommend: async () => ({ id: 'profile' }) },
          mailbox: {},
          journal: council.journal,
          wait: {},
        } as unknown as RecipePorts,
        { cwd: '/workspace', topic: 'timeout', capabilities: [], peerCount: 1, rounds: 1, timeoutMs: 0 },
      ),
    /council round 1 timed out/,
  );
  assert.deepEqual(council.calls, [
    'create',
    'spawn:p_council-peer-1_1',
    'cancel:p_council-peer-1_1',
    'close:failed',
  ]);

  const mapReduce = makeRecorder();
  await assert.rejects(
    () =>
      runMapReduce(
        {
          runs: mapReduce.runs,
          participants: mapReduce.participants,
          catalog: {},
          mailbox: {},
          journal: mapReduce.journal,
          wait: {},
        } as unknown as RecipePorts,
        {
          cwd: '/workspace',
          shards: [{ id: 's1', brief: 'shard' }],
          mapperCapabilities: [],
          reducerCapabilities: [],
          reducerBrief: () => 'reduce',
          timeoutMs: 0,
        },
      ),
    /map-reduce timed out/,
  );
  assert.deepEqual(mapReduce.calls, [
    'create',
    'spawn:p_mapper_1',
    'spawn:p_reducer_2',
    'cancel:p_mapper_1',
    'cancel:p_reducer_2',
    'close:failed',
  ]);

  const swarm = makeRecorder();
  await assert.rejects(
    () =>
      runBlackboardSwarm(
        {
          runs: swarm.runs,
          participants: swarm.participants,
          catalog: {},
          mailbox: {},
          journal: swarm.journal,
          wait: {},
        } as unknown as RecipePorts,
        { cwd: '/workspace', tasks: [], workerCount: 1, capabilities: [], timeoutMs: 0 },
      ),
    /swarm timed out/,
  );
  assert.deepEqual(swarm.calls, [
    'create',
    'spawn:p_swarm-worker_1',
    'cancel:p_swarm-worker_1',
    'close:failed',
  ]);
});

test('council aborts and cleans up when a peer fails mid-round instead of re-prompting it', async () => {
  const runId = 'run_council_fail' as ParticipantId;
  const run = { id: runId, state: 'active' } as CoordRun;
  const calls: string[] = [];
  const states = new Map<ParticipantId, Participant['state']>();
  const participant = (id: ParticipantId, state: Participant['state']): Participant =>
    ({
      id,
      address: `agent:${id}`,
      rootId: runId,
      parentId: runId,
      depth: 1,
      role: 'council-peer',
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: '/workspace',
      state,
      turnCount: 0,
      createdAt: 0,
      updatedAt: 0,
    }) as Participant;

  const ports = {
    runs: {
      create: async () => {
        calls.push('create');
        return run;
      },
      close: async (_id: ParticipantId, state: CoordRun['state']) => {
        calls.push(`close:${state}`);
        return { ...run, state };
      },
    },
    participants: {
      spawn: async () => {
        const id = `p${states.size + 1}` as ParticipantId;
        states.set(id, 'running');
        calls.push(`spawn:${id}`);
        return participant(id, 'running');
      },
      get: async (id: ParticipantId) => {
        const state = states.get(id);
        return state === undefined ? null : participant(id, state);
      },
      prompt: async (id: ParticipantId) => {
        calls.push(`prompt:${id}`);
        states.set(id, id === 'p2' ? 'failed' : 'waiting');
      },
      list: async () => [...states.entries()].map(([id, state]) => participant(id, state)),
      cancel: async (id: ParticipantId) => {
        calls.push(`cancel:${id}`);
        states.set(id, 'cancelled');
      },
    },
    catalog: { recommend: async () => ({ id: 'profile' }) },
    mailbox: {},
    journal: { head: async () => 0 },
    wait: { wait: async () => ({ settled: true, headSeq: 1 }) },
  } as unknown as RecipePorts;

  await assert.rejects(
    () =>
      runCouncil(ports, {
        cwd: '/workspace',
        topic: 'fail',
        capabilities: [],
        peerCount: 2,
        rounds: 2,
      }),
    /council round 1 peer 'p2' ended failed/,
  );
  assert.deepEqual(calls, [
    'create',
    'spawn:p1',
    'spawn:p2',
    'prompt:p1',
    'prompt:p2',
    'cancel:p1',
    'close:failed',
  ]);
});

function makeTestParticipant(
  id: string,
  rootId: ParticipantId,
  role: string,
  state: Participant['state'],
  opts: { readonly name?: string; readonly turnCount?: number; readonly summary?: string } = {},
): Participant {
  return {
    id: id as ParticipantId,
    address: `agent:${id}` as Participant['address'],
    rootId,
    parentId: rootId,
    depth: 1,
    role,
    ...(opts.name !== undefined ? { name: opts.name } : {}),
    sessionId: `s_${id}`,
    adapterId: 'a1',
    model: 'm1',
    cwd: '/workspace',
    state,
    turnCount: opts.turnCount ?? 0,
    createdAt: 1,
    updatedAt: 1,
    ...(opts.summary !== undefined
      ? {
          report: {
            outcome: state === 'completed' ? ('succeeded' as const) : ('failed' as const),
            summary: opts.summary,
          },
        }
      : {}),
  };
}

function makeAskMessage(id: string, kind: 'question' | 'escalation'): CoordMessage {
  return {
    id: id as CoordMessage['id'],
    seq: 1,
    from: 'agent:child' as CoordMessage['from'],
    to: 'agent:parent' as CoordMessage['to'],
    kind,
    status: 'pending',
    body: 'Proceed?',
    createdAt: 1,
    resolvedAt: null,
  };
}

function makeAskEvent(
  rootId: ParticipantId,
  messageId: string,
  type: 'message.question' | 'attention.escalated',
) {
  return {
    seq: 2,
    type,
    rootId,
    subjectId: 'agent:child',
    data: { messageId },
    ts: 1,
  };
}

function makeStubPorts(): {
  readonly ports: RecipePorts & { readonly runs: RunPort };
  readonly created: CreateRunInput[];
  readonly closed: Array<{ readonly id: ParticipantId; readonly state: string }>;
  readonly waits: WaitInput[];
} {
  const created: CreateRunInput[] = [];
  const closed: Array<{ readonly id: ParticipantId; readonly state: string }> = [];
  const waits: WaitInput[] = [];
  let seq = 0;
  const runs: RunPort = {
    create: async (input) => {
      created.push(input);
      seq += 1;
      return {
        id: `run_${seq}` as ParticipantId,
        originSessionId: input.originSessionId ?? null,
        cwd: input.cwd,
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        state: 'active',
        deadlineAt: input.deadlineAt ?? null,
        createdAt: 1,
        updatedAt: 1,
      };
    },
    get: async () => null,
    list: async () => [],
    update: async (id) => {
      throw new Error(`unexpected run update ${id}`);
    },
    close: async (id, state = 'completed') => {
      closed.push({ id, state });
      return {
        id,
        originSessionId: null,
        cwd: '/workspace',
        state,
        deadlineAt: null,
        createdAt: 1,
        updatedAt: 1,
      };
    },
  };
  const participants: ParticipantPort = {
    spawn: async () => {
      throw new Error('participant spawn stub not configured');
    },
    attach: async () => {
      throw new Error('participant attach stub not configured');
    },
    get: async () => null,
    resolve: async () => null,
    list: async () => [],
    prompt: async () => undefined,
    cancel: async () => undefined,
    close: async () => undefined,
  };
  const catalog: CatalogPort = {
    list: async () => [],
    get: async () => null,
    recommend: async () => {
      throw new Error('catalog recommend stub not configured');
    },
    resolveSpawnTarget: async () => {
      throw new Error('catalog resolve stub not configured');
    },
    upsert: async () => {
      throw new Error('catalog upsert stub not configured');
    },
    remove: async () => false,
    discoverAdapterModels: async () => [],
  };
  const mailbox: MailboxPort = {
    send: async () => {
      throw new Error('mailbox send stub not configured');
    },
    reply: async () => {
      throw new Error('mailbox reply stub not configured');
    },
    get: async () => null,
    inbox: async () => [],
    ack: async () => 0,
    waitForMessage: async () => null,
    expire: async () => undefined,
  };
  const journal: JournalPort = {
    append: async (input) => ({
      seq: 1,
      type: input.type,
      ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
      ...(input.subjectId !== undefined ? { subjectId: input.subjectId } : {}),
      data: input.data ?? {},
      ts: 1,
    }),
    read: async () => ({ headSeq: 0, events: [], truncated: false }),
    head: async () => 0,
    subscribe: () => () => undefined,
    wait: async (input) => {
      waits.push(input);
      return { settled: false, headSeq: 0, events: [], truncated: false };
    },
  };
  return {
    ports: {
      runs,
      participants,
      catalog,
      mailbox,
      journal,
      wait: { wait: journal.wait },
    },
    created,
    closed,
    waits,
  };
}

test('ask-aware recipe waits fail fast with cleanup on unanswered questions in every recipe', async () => {
  const cases: Array<{
    readonly name: string;
    readonly recipe: string;
    readonly reason: string;
    readonly run: (ports: RecipePorts, question: CoordMessage) => Promise<unknown>;
  }> = [];
  const question = makeAskMessage('msg_q', 'question');

  cases.push({
    name: 'council',
    recipe: 'council',
    reason: 'council_aborted',
    run: async (ports) =>
      runCouncil(ports, {
        cwd: '/workspace',
        topic: 'ask-aware',
        capabilities: [],
        peerCount: 1,
        rounds: 1,
        timeoutMs: 10_000,
      }),
  });
  cases.push({
    name: 'workflow',
    recipe: 'workflow',
    reason: 'workflow_aborted',
    run: async (ports) =>
      runWorkflow(ports, {
        cwd: '/workspace',
        workflowId: 'wf_ask',
        timeoutMs: 10_000,
        steps: [{ id: 'A', role: 'worker', buildBrief: () => 'brief' }],
      }),
  });
  cases.push({
    name: 'swarm',
    recipe: 'swarm',
    reason: 'swarm_aborted',
    run: async (ports) =>
      runBlackboardSwarm(ports, {
        cwd: '/workspace',
        tasks: [],
        workerCount: 1,
        capabilities: [],
        timeoutMs: 10_000,
      }),
  });
  cases.push({
    name: 'map-reduce',
    recipe: 'map-reduce',
    reason: 'map-reduce_aborted',
    run: async (ports) =>
      runMapReduce(ports, {
        cwd: '/workspace',
        shards: [],
        mapperCapabilities: [],
        reducerCapabilities: [],
        reducerBrief: () => 'reduce',
        timeoutMs: 10_000,
      }),
  });
  cases.push({
    name: 'pair-review',
    recipe: 'pair-review',
    reason: 'pair-review_aborted',
    run: async (ports) =>
      runPairReview(ports, {
        cwd: '/workspace',
        task: 'ask-aware pair review',
        timeoutMs: 10_000,
      }),
  });

  for (const testCase of cases) {
    const stub = makeStubPorts();
    const participantId = `p_${testCase.name}` as ParticipantId;
    const rootId = 'run_ask' as ParticipantId;
    let current = makeTestParticipant(participantId, rootId, 'worker', 'running');
    const cancelled: Array<{
      readonly id: ParticipantId;
      readonly reason: string;
      readonly cascade: boolean;
    }> = [];
    const replies: Array<{ readonly messageId: string; readonly answer: string }> = [];
    const mailbox: MailboxPort = {
      ...({
        send: async () => {
          throw new Error('unused');
        },
        reply: async (messageId, input) => {
          replies.push({ messageId, answer: input.answer });
          return { ...question, id: messageId, status: 'answered', answer: input.answer };
        },
        get: async (messageId) => (messageId === question.id ? question : null),
        inbox: async () => [],
        ack: async () => 0,
        waitForMessage: async () => null,
        expire: async () => undefined,
      } satisfies MailboxPort),
    };
    const participants: ParticipantPort = {
      spawn: async (input) => {
        current = makeTestParticipant(
          participantId,
          input.rootId ?? rootId,
          input.role,
          input.role === 'reviewer' ? 'completed' : 'running',
          { ...(input.name !== undefined ? { name: input.name } : {}) },
        );
        return current;
      },
      attach: async () => makeTestParticipant(rootId, rootId, 'coordinator', 'running'),
      get: async (id) => (id === participantId ? current : null),
      resolve: async () => null,
      list: async () => [current],
      prompt: async () => undefined,
      cancel: async (id, reason, opts) => {
        cancelled.push({ id, reason: reason ?? '', cascade: opts?.cascade === true });
        current = { ...current, state: 'cancelled' };
      },
      close: async () => undefined,
    };
    const waitPort = {
      wait: async (input: WaitInput): Promise<WaitResult> => {
        stub.waits.push(input);
        const waitRoot = input.rootId ?? rootId;
        return {
          settled: true,
          headSeq: 2,
          events: [makeAskEvent(waitRoot, question.id, 'message.question')],
          truncated: false,
        };
      },
    };
    const ports: RecipePorts = {
      ...stub.ports,
      participants,
      mailbox,
      wait: waitPort,
      catalog: {
        ...stub.ports.catalog,
        recommend: async () => ({
          id: 'profile-1',
          title: 'Profile',
          adapterId: 'a1',
          model: 'm1',
          costTier: 'standard',
          capabilities: [],
          goodFor: 'test',
          priority: 1,
          enabled: true,
          source: 'db',
          updatedAt: 1,
          adapterInstalled: true,
          adapterAuthenticated: true,
          modelStatus: 'verified',
          ready: true,
        }),
      },
    };
    if (testCase.name === 'pair-review') {
      // First wait is for the coder; later reviewer spawn completes immediately.
      participants.spawn = async (input) => {
        current = makeTestParticipant(participantId, input.rootId ?? rootId, input.role, 'running', {
          ...(input.name !== undefined ? { name: input.name } : {}),
        });
        return current;
      };
    }
    await assert.rejects(
      () => testCase.run(ports, question),
      new RegExp(`recipe wait interrupted by unanswered question '${question.id}'`),
    );
    assert.equal(replies.length, 0, `${testCase.name} must not reply without a handler`);
    assert.ok(
      stub.waits.every((input) => {
        const interrupts = input.interruptTypes ?? [];
        return (
          interrupts.includes('message.question') &&
          interrupts.includes('attention.escalated') &&
          input.timeoutMs !== undefined &&
          input.timeoutMs > 0
        );
      }),
      `${testCase.name} waits must pass ask interrupt types`,
    );
    assert.ok(
      cancelled.some(
        (entry) => entry.id === participantId && entry.reason === testCase.reason && entry.cascade === true,
      ),
      `${testCase.name} must cancel the blocked participant`,
    );
    assert.deepEqual(
      stub.closed.map((entry) => entry.state),
      ['failed'],
      `${testCase.name} must close its owned run failed`,
    );
  }
});

test('ask-aware recipe wait advances cursor and handles question callbacks', async () => {
  const stub = makeStubPorts();
  const runId = 'run_cb' as ParticipantId;
  const peerId = 'p_cb' as ParticipantId;
  let peer = makeTestParticipant(peerId, runId, 'council-peer-1', 'waiting', {
    name: 'peer-1',
    turnCount: 0,
  });
  const question = makeAskMessage('msg_cb', 'question');
  const replies: Array<{ readonly messageId: string; readonly answer: string; readonly detail?: string }> =
    [];
  let waitCalls = 0;
  const participants: ParticipantPort = {
    ...stub.ports.participants,
    spawn: async (input) => {
      peer = makeTestParticipant(peerId, input.rootId ?? runId, input.role, 'waiting', {
        name: input.name ?? 'peer-1',
        turnCount: 0,
      });
      return peer;
    },
    get: async (id) => (id === peerId ? peer : null),
    list: async () => [peer],
    prompt: async () => undefined,
    cancel: async () => undefined,
  };
  const port: RecipePorts = {
    ...stub.ports,
    participants,
    catalog: {
      ...stub.ports.catalog,
      recommend: async () => ({
        id: 'profile-1',
        title: 'Profile',
        adapterId: 'a1',
        model: 'm1',
        costTier: 'standard',
        capabilities: [],
        goodFor: 'test',
        priority: 1,
        enabled: true,
        source: 'db',
        updatedAt: 1,
        adapterInstalled: true,
        adapterAuthenticated: true,
        modelStatus: 'verified',
        ready: true,
      }),
    },
    mailbox: {
      ...({
        send: async () => question,
        reply: async (messageId, input) => {
          replies.push({
            messageId,
            answer: input.answer,
            ...(input.detail !== undefined ? { detail: input.detail } : {}),
          });
          return { ...question, id: messageId, status: 'answered', answer: input.answer };
        },
        get: async (messageId) => (messageId === question.id ? question : null),
        inbox: async () => [],
        ack: async () => 0,
        waitForMessage: async () => null,
        expire: async () => undefined,
      } satisfies MailboxPort),
    },
    wait: {
      wait: async (input: WaitInput): Promise<WaitResult> => {
        stub.waits.push(input);
        waitCalls += 1;
        if (waitCalls === 1) {
          return {
            settled: true,
            headSeq: 5,
            events: [makeAskEvent(runId, question.id, 'message.question')],
            truncated: false,
          };
        }
        peer = { ...peer, state: 'waiting', turnCount: peer.turnCount + 1 };
        return {
          settled: true,
          headSeq: 7,
          events: [
            {
              seq: 6,
              type: 'participant.turn.completed',
              rootId: runId,
              subjectId: peerId,
              data: { participantId: peerId },
              ts: 2,
            },
          ],
          truncated: false,
        };
      },
    },
  };
  const result = await runCouncil(port, {
    cwd: '/workspace',
    topic: 'callback',
    capabilities: [],
    peerCount: 1,
    rounds: 1,
    timeoutMs: 10_000,
    onQuestion: async () => ({ answer: 'yes', detail: 'proceed' }),
  });
  assert.equal(result.peers.length, 1);
  assert.deepEqual(replies, [{ messageId: question.id, answer: 'yes', detail: 'proceed' }]);
  assert.equal(stub.waits.length, 2);
  assert.equal(stub.waits[0]?.interruptTypes?.join(','), 'message.question,attention.escalated');
  assert.equal(stub.waits[1]?.afterSeq, 5, 'cursor must advance past the handled ask');
  assert.deepEqual(
    stub.closed.map((entry) => entry.state),
    ['completed'],
  );
});

test('recipe runs propagate resolved deadlines and close owned runs on every exit', async () => {
  const now = () => 1_000;
  const cases: Array<{
    readonly kind: string;
    readonly invoke: (ports: RecipePorts) => Promise<unknown>;
  }> = [
    {
      kind: 'council',
      invoke: (ports) =>
        runCouncil(ports, {
          cwd: '/workspace',
          topic: 'deadline',
          capabilities: [],
          peerCount: 0,
          rounds: 1,
          timeoutMs: 100,
          now,
        }),
    },
    {
      kind: 'workflow',
      invoke: (ports) =>
        runWorkflow(ports, {
          cwd: '/workspace',
          workflowId: 'wf_deadline',
          steps: [],
          timeoutMs: 100,
          now,
        }),
    },
    {
      kind: 'swarm',
      invoke: (ports) =>
        runBlackboardSwarm(ports, {
          cwd: '/workspace',
          tasks: [],
          workerCount: 0,
          capabilities: [],
          timeoutMs: 100,
          now,
        }),
    },
    {
      kind: 'map-reduce',
      invoke: (ports) =>
        runMapReduce(ports, {
          cwd: '/workspace',
          shards: [],
          mapperCapabilities: [],
          reducerCapabilities: [],
          reducerBrief: () => 'reduce',
          timeoutMs: 100,
          now,
        }),
    },
    {
      kind: 'pair-review',
      invoke: (ports) =>
        runPairReview(ports, {
          cwd: '/workspace',
          task: 'deadline review',
          timeoutMs: 100,
          now,
        }),
    },
    {
      kind: 'orchestrator',
      invoke: (ports) => runOrchestrator(ports, { cwd: '/workspace', tasks: [], timeoutMs: 100, now }),
    },
  ];

  for (const testCase of cases) {
    const stub = makeStubPorts();
    const runId = `run_${testCase.kind}` as ParticipantId;
    const completedParticipant = makeTestParticipant(`p_${testCase.kind}`, runId, 'worker', 'completed');
    const participants: ParticipantPort = {
      ...stub.ports.participants,
      spawn: async () => completedParticipant,
      get: async () => completedParticipant,
      list: async () => [completedParticipant],
    };
    const ports: RecipePorts = {
      ...stub.ports,
      runs: {
        ...({
          create: async (input) => {
            stub.created.push(input);
            return {
              id: runId,
              originSessionId: input.originSessionId ?? null,
              cwd: input.cwd,
              ...(input.kind !== undefined ? { kind: input.kind } : {}),
              ...(input.title !== undefined ? { title: input.title } : {}),
              state: 'active',
              deadlineAt: input.deadlineAt ?? null,
              createdAt: 1,
              updatedAt: 1,
            };
          },
          get: async () => null,
          list: async () => [],
          update: async () => {
            throw new Error('unused');
          },
          close: async (id, state = 'completed') => {
            stub.closed.push({ id, state });
            return {
              id,
              originSessionId: null,
              cwd: '/workspace',
              state,
              deadlineAt: null,
              createdAt: 1,
              updatedAt: 1,
            };
          },
        } satisfies RunPort),
      },
      participants,
      ...(testCase.kind === 'workflow'
        ? {
            state: {
              get: async () => null,
              put: async () => {
                throw new Error('unused');
              },
              list: async () => [],
              delete: async () => false,
            },
          }
        : {}),
    };
    await testCase.invoke(ports);
    assert.equal(stub.created.length, 1, `${testCase.kind} creates one owned run`);
    assert.equal(stub.created[0]?.kind, testCase.kind);
    assert.equal(stub.created[0]?.deadlineAt, 1_100, `${testCase.kind} propagates deadlineAt`);
    assert.deepEqual(stub.closed, [{ id: runId, state: 'completed' }]);
  }
});

test('ask-aware recipe waits resolve escalation callbacks through the attention port', async () => {
  const stub = makeStubPorts();
  const runId = 'run_sw_esc' as ParticipantId;
  const workerId = 'p_sw_esc' as ParticipantId;
  const escalation = makeAskMessage('msg_e', 'escalation');
  let worker = makeTestParticipant(workerId, runId, 'swarm-worker', 'running', { name: 'swarm-1' });
  const resolved: Array<{ readonly id: string; readonly type: string }> = [];
  let waitCalls = 0;
  const port: RecipePorts = {
    ...stub.ports,
    runs: {
      ...stub.ports.runs,
      create: async (input) => {
        stub.created.push(input);
        return {
          id: runId,
          originSessionId: null,
          cwd: input.cwd,
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          state: 'active',
          deadlineAt: input.deadlineAt ?? null,
          createdAt: 1,
          updatedAt: 1,
        };
      },
      close: async (id, state = 'completed') => {
        stub.closed.push({ id, state });
        return {
          id,
          originSessionId: null,
          cwd: '/workspace',
          state,
          deadlineAt: null,
          createdAt: 1,
          updatedAt: 1,
        };
      },
    },
    participants: {
      ...stub.ports.participants,
      spawn: async () => worker,
      get: async (id) => (id === workerId ? worker : null),
      list: async () => [worker],
      cancel: async () => undefined,
    },
    mailbox: {
      ...stub.ports.mailbox,
      get: async (id) => (id === escalation.id ? escalation : null),
    },
    attention: {
      escalate: async () => escalation,
      resolve: async (messageId, outcome) => {
        resolved.push({ id: messageId, type: outcome.type });
      },
    },
    wait: {
      wait: async (input: WaitInput): Promise<WaitResult> => {
        stub.waits.push(input);
        waitCalls += 1;
        if (waitCalls === 1) {
          return {
            settled: true,
            headSeq: 3,
            events: [makeAskEvent(runId, escalation.id, 'attention.escalated')],
            truncated: false,
          };
        }
        worker = { ...worker, state: 'completed' };
        return { settled: true, headSeq: 5, events: [], truncated: false };
      },
    },
  };
  const result = await runBlackboardSwarm(port, {
    cwd: '/workspace',
    tasks: [],
    workerCount: 1,
    capabilities: [],
    timeoutMs: 10_000,
    onEscalation: async () => ({ type: 'selected', optionId: 'allow' }),
  });
  assert.equal(result.workers.length, 1);
  assert.deepEqual(resolved, [{ id: escalation.id, type: 'selected' }]);
  assert.equal(stub.waits.length, 2);
  assert.equal(stub.waits[0]?.interruptTypes?.join(','), 'message.question,attention.escalated');
  assert.equal(stub.waits[1]?.afterSeq, 3, 'cursor must advance past the handled escalation');
  assert.deepEqual(stub.closed, [{ id: runId, state: 'completed' }]);
});

test('council closes its owned run when settlePeersOnExit is false; pair-review handles undefined run ownership', async () => {
  const stub = makeStubPorts();
  const runId = 'run_council_open' as ParticipantId;
  const peer = makeTestParticipant('p_open', runId, 'council-peer-1', 'waiting', {
    name: 'peer-1',
    turnCount: 0,
  });
  let prompted = false;
  const councilPort: RecipePorts = {
    ...stub.ports,
    runs: {
      ...({
        create: async (input) => {
          stub.created.push(input);
          return {
            id: runId,
            originSessionId: null,
            cwd: input.cwd,
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            state: 'active',
            deadlineAt: input.deadlineAt ?? null,
            createdAt: 1,
            updatedAt: 1,
          };
        },
        get: async () => null,
        list: async () => [],
        update: async () => {
          throw new Error('unused');
        },
        close: async (id, state = 'completed') => {
          stub.closed.push({ id, state });
          return {
            id,
            originSessionId: null,
            cwd: '/workspace',
            state,
            deadlineAt: null,
            createdAt: 1,
            updatedAt: 1,
          };
        },
      } satisfies RunPort),
    },
    participants: {
      ...stub.ports.participants,
      spawn: async () => peer,
      get: async () => peer,
      list: async () => [peer],
      prompt: async () => {
        prompted = true;
      },
      cancel: async () => {
        throw new Error('should not cancel without settlePeersOnExit');
      },
    },
    catalog: {
      ...stub.ports.catalog,
      recommend: async () => ({
        id: 'profile-1',
        title: 'Profile',
        adapterId: 'a1',
        model: 'm1',
        costTier: 'standard',
        capabilities: [],
        goodFor: 'test',
        priority: 1,
        enabled: true,
        source: 'db',
        updatedAt: 1,
        adapterInstalled: true,
        adapterAuthenticated: true,
        modelStatus: 'verified',
        ready: true,
      }),
    },
    wait: {
      wait: async (input) => {
        stub.waits.push(input);
        return {
          settled: true,
          headSeq: 2,
          events: [
            {
              seq: 2,
              type: 'participant.turn.completed',
              rootId: runId,
              subjectId: peer.id,
              data: { participantId: peer.id },
              ts: 1,
            },
          ],
          truncated: false,
        };
      },
    },
  };
  // Complete the round once the wait returns: prompt marks turnCount=1 via list snapshot below.
  let roundTurns = 0;
  councilPort.participants.list = async () => {
    roundTurns += 1;
    if (roundTurns > 1 && prompted) return [{ ...peer, state: 'waiting', turnCount: 1 }];
    return [peer];
  };
  const council = await runCouncil(councilPort, {
    cwd: '/workspace',
    topic: 'open',
    capabilities: [],
    peerCount: 1,
    rounds: 1,
    settlePeersOnExit: false,
  });
  assert.equal(council.peers.length, 1);
  assert.deepEqual(stub.closed, [{ id: runId, state: 'completed' }]);

  const noRunStub = makeStubPorts();
  const coder = makeTestParticipant('p_nr_coder', 'root_nr' as ParticipantId, 'implementer', 'completed');
  const reviewer = makeTestParticipant('p_nr_rev', 'root_nr' as ParticipantId, 'reviewer', 'completed');
  const byRole = new Map([
    ['implementer', coder],
    ['reviewer', reviewer],
  ]);
  const noRunPort: RecipePorts = {
    participants: {
      ...noRunStub.ports.participants,
      spawn: async (input) => byRole.get(input.role) ?? coder,
      get: async (id) => [...byRole.values()].find((p) => p.id === id) ?? null,
    },
    catalog: noRunStub.ports.catalog,
    mailbox: noRunStub.ports.mailbox,
    journal: noRunStub.ports.journal,
    wait: noRunStub.ports.wait,
  };
  const pair = await runPairReview(noRunPort, { cwd: '/workspace', task: 'no run port' });
  assert.equal(pair.approved, true);
  assert.equal(noRunStub.created.length, 0);
  assert.equal(noRunStub.closed.length, 0);

  const cancelStub = makeStubPorts();
  const failingCoder = makeTestParticipant(
    'p_nr_fail',
    'root_nr_fail' as ParticipantId,
    'implementer',
    'running',
  );
  const cancelled: Array<{ readonly id: ParticipantId; readonly reason: string; readonly cascade: boolean }> =
    [];
  const failingPort: RecipePorts = {
    participants: {
      ...cancelStub.ports.participants,
      spawn: async () => failingCoder,
      get: async (id) => (id === failingCoder.id ? failingCoder : null),
      cancel: async (id, reason, opts) => {
        cancelled.push({ id, reason: reason ?? '', cascade: opts?.cascade === true });
      },
    },
    catalog: cancelStub.ports.catalog,
    mailbox: cancelStub.ports.mailbox,
    journal: cancelStub.ports.journal,
    wait: cancelStub.ports.wait,
  };
  await assert.rejects(
    () => runPairReview(failingPort, { cwd: '/workspace', task: 'no run failure', timeoutMs: 0 }),
    /pair-review coder round 1 timed out/,
  );
  assert.deepEqual(cancelled, [{ id: failingCoder.id, reason: 'pair-review_aborted', cascade: true }]);
  assert.equal(cancelStub.created.length, 0);
  assert.equal(cancelStub.closed.length, 0);
});

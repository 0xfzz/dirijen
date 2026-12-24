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
  type CoordRun,
  coordDbPath,
  createCoordService,
  type Participant,
  type ParticipantId,
  type RecipePorts,
  runBlackboardSwarm,
  runCouncil,
  runMapReduce,
  runOrchestrator,
  runPairReview,
  runWorkflow,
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

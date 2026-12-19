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
  coordDbPath,
  createCoordService,
  type RecipePorts,
  runCouncil,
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

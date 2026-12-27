import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  ALL_COORD_SCOPES,
  CoordError,
  coordDbPath,
  createCoordService,
  DEFAULT_COORD_CAPS,
  type LeaseClaims,
  PARTICIPANT_DEFAULT_CAPS,
  PARTICIPANT_DEFAULT_SCOPES,
  type ParticipantId,
} from '../src/index.ts';

function makeTestAdapter(id: string, selectable: boolean, models: readonly string[]) {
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
    capabilities: { streaming: true, resume: true, selectModel: selectable },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    ...(selectable
      ? {
          models: async () => models.map((m) => ({ id: m, name: m, contextWindow: 128_000 })),
        }
      : {}),
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
}

function coordClaims(rootId = 'p_root' as ParticipantId): LeaseClaims {
  return {
    leaseId: 'lse_coord' as LeaseClaims['leaseId'],
    subjectId: rootId,
    kind: 'coordinator',
    rootId,
    parentId: null,
    depth: 0,
    scopes: ALL_COORD_SCOPES,
    caps: DEFAULT_COORD_CAPS,
  };
}

function participantClaims(rootId = 'p_root' as ParticipantId): LeaseClaims {
  return {
    leaseId: 'lse_child' as LeaseClaims['leaseId'],
    subjectId: 'p_child' as ParticipantId,
    kind: 'participant',
    rootId,
    parentId: rootId,
    depth: 1,
    scopes: [...PARTICIPANT_DEFAULT_SCOPES, 'spawn'],
    caps: PARTICIPANT_DEFAULT_CAPS,
  };
}

test('catalog: 3-tier precedence (db < user < workspace) and live model readiness', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-catalog-'));
  const stateDir = join(dir, 'state');
  const workspaceDir = join(dir, 'repo');
  mkdirSync(join(workspaceDir, '.ansambel'), { recursive: true });

  const dirijen = await createDirijen({
    stateDir,
    adapters: [
      makeTestAdapter('synth-a', true, ['model-fast', 'model-std', 'model-frontier']),
      makeTestAdapter('synth-fixed', false, []),
    ],
  });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });

  try {
    await service.catalog.upsert({
      id: 'scout',
      title: 'DB Scout',
      adapterId: 'synth-a',
      model: 'model-std',
      costTier: 'standard',
      capabilities: ['explore'],
      goodFor: 'DB level',
      priority: 0,
      enabled: true,
    });

    writeFileSync(
      join(stateDir, 'agent-catalog.json'),
      JSON.stringify({
        entries: [
          {
            id: 'scout',
            title: 'User Scout',
            adapterId: 'synth-a',
            model: 'model-fast',
            costTier: 'economy',
            capabilities: ['explore'],
            goodFor: 'User level',
          },
          {
            id: 'stale',
            title: 'Stale Model',
            adapterId: 'synth-a',
            model: 'model-deleted',
            costTier: 'economy',
            capabilities: ['explore'],
            goodFor: 'Should be marked missing',
          },
        ],
      }),
    );

    writeFileSync(
      join(workspaceDir, '.ansambel', 'agent-catalog.json'),
      JSON.stringify({
        entries: [
          {
            id: 'scout',
            title: 'Workspace Scout',
            adapterId: 'synth-a',
            model: 'model-fast',
            costTier: 'economy',
            capabilities: ['explore', 'search'],
            goodFor: 'Workspace override',
          },
        ],
      }),
    );

    const list = await service.catalog.list({ cwd: workspaceDir });
    const scout = list.find((e) => e.id === 'scout');
    assert.ok(scout);
    assert.equal(scout.source, 'workspace');
    assert.equal(scout.title, 'Workspace Scout');
    assert.equal(scout.ready, true);
    assert.equal(scout.modelStatus, 'verified');
    assert.equal(scout.contextWindow, 128_000);

    const stale = list.find((e) => e.id === 'stale');
    assert.ok(stale);
    assert.equal(stale.ready, false);
    assert.equal(stale.modelStatus, 'missing');

    const discovered = await service.catalog.discoverAdapterModels();
    const synthA = discovered.find((d) => d.adapterId === 'synth-a');
    assert.ok(synthA);
    assert.equal(synthA.models.length, 3);
    const fastModel = synthA.models.find((m) => m.id === 'model-fast');
    assert.deepEqual(fastModel?.catalogProfileIds, ['scout']);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('catalog: cheapest-capable recommend and 4-layer cost/model guardrails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-catalog-guard-'));
  const stateDir = join(dir, 'state');

  const dirijen = await createDirijen({
    stateDir,
    adapters: [
      makeTestAdapter('synth-a', true, ['model-fast', 'model-std', 'model-frontier']),
      makeTestAdapter('synth-fixed', false, []),
    ],
  });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });

  try {
    await service.catalog.upsert({
      id: 'cheap-coder',
      title: 'Cheap Coder',
      adapterId: 'synth-a',
      model: 'model-fast',
      costTier: 'economy',
      capabilities: ['implement', 'tests'],
      goodFor: 'Quick edits',
      priority: 1,
      enabled: true,
    });
    await service.catalog.upsert({
      id: 'std-coder',
      title: 'Std Coder',
      adapterId: 'synth-a',
      model: 'model-std',
      costTier: 'standard',
      capabilities: ['implement', 'tests', 'architecture'],
      goodFor: 'Standard coding',
      priority: 10,
      enabled: true,
    });
    await service.catalog.upsert({
      id: 'frontier-arch',
      title: 'Frontier Architect',
      adapterId: 'synth-a',
      model: 'model-frontier',
      costTier: 'frontier',
      capabilities: ['architecture', 'security-review'],
      goodFor: 'Deep reasoning',
      priority: 100,
      enabled: true,
    });

    // Cheapest capable wins first: economy beats standard even with lower priority
    const rec = await service.catalog.recommend({ capabilities: ['implement', 'tests'] }, { cwd: dir });
    assert.equal(rec.id, 'cheap-coder');

    // Blind --adapter without --model is rejected (MODEL_REQUIRED)
    await assert.rejects(
      () =>
        service.catalog.resolveSpawnTarget({
          adapterId: 'synth-a',
          cwd: dir,
          claims: coordClaims(),
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'MODEL_REQUIRED',
    );

    // Fixed-model adapter (selectable=false) allows model=null for a catalog-author lease
    const fixedTarget = await service.catalog.resolveSpawnTarget({
      adapterId: 'synth-fixed',
      model: null,
      maxCostTier: 'frontier',
      cwd: dir,
      claims: {
        ...coordClaims(),
        caps: { ...DEFAULT_COORD_CAPS, allowUncatalogedModels: true },
      },
    });
    assert.equal(fixedTarget.adapterId, 'synth-fixed');
    assert.equal(fixedTarget.model, null);

    // Frontier profile is blocked by default maxCostTier ('standard')
    await assert.rejects(
      () =>
        service.catalog.resolveSpawnTarget({
          profileId: 'frontier-arch',
          cwd: dir,
          claims: coordClaims(),
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'COST_TIER_EXCEEDED',
    );

    // Frontier succeeds when coordinator explicitly passes maxCostTier: 'frontier'
    const frontierTarget = await service.catalog.resolveSpawnTarget({
      profileId: 'frontier-arch',
      maxCostTier: 'frontier',
      cwd: dir,
      claims: coordClaims(),
    });
    assert.equal(frontierTarget.model, 'model-frontier');
    assert.equal(frontierTarget.costTier, 'frontier');

    // Participant lease cannot launch frontier even if it passes maxCostTier: 'frontier'
    await assert.rejects(
      () =>
        service.catalog.resolveSpawnTarget({
          profileId: 'frontier-arch',
          maxCostTier: 'frontier',
          cwd: dir,
          claims: participantClaims(),
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'COST_TIER_EXCEEDED',
    );

    // Participant lease cannot launch uncataloged (adapterId, model)
    const dirijen2 = await createDirijen({
      stateDir: join(dir, 'state2'),
      adapters: [makeTestAdapter('synth-b', true, ['uncataloged-model'])],
    });
    const service2 = createCoordService({
      path: coordDbPath(join(dir, 'state2')),
      dirijen: dirijen2,
      stateDir: join(dir, 'state2'),
    });
    try {
      await assert.rejects(
        () =>
          service2.catalog.resolveSpawnTarget({
            adapterId: 'synth-b',
            model: 'uncataloged-model',
            maxCostTier: 'frontier',
            cwd: dir,
            claims: participantClaims(),
          }),
        (err: unknown) => err instanceof CoordError && err.code === 'MODEL_NOT_CATALOGED',
      );
    } finally {
      await service2.close();
      await dirijen2.close();
    }
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

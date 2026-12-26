import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  coordDbPath,
  createCoordService,
  mapErrorToMcp,
  type ParticipantId,
  prepareRecipeRunMeta,
  RECIPE_GUIDANCE,
  RECIPE_GUIDANCE_IDS,
  RecipeGuidanceError,
  recipeGuidanceDigest,
  recipeMetaKey,
  validateRecipeStatePut,
} from '../src/index.ts';

test('recipe guidance prepares canonical meta and rejects malformed recipe creates', () => {
  for (const id of RECIPE_GUIDANCE_IDS) {
    const spec = RECIPE_GUIDANCE[id];
    const prepared = prepareRecipeRunMeta(id, { recipe: id, recipeVersion: '1' });
    assert.ok(prepared);
    assert.equal(prepared.recipeId, id);
    assert.equal(prepared.meta['recipe'], id);
    assert.equal(prepared.meta['recipeVersion'], '1');
    assert.equal(prepared.meta['skillDigest'], spec.skillDigest);
    assert.equal(prepared.stateMeta['phase'], spec.initialPhase);
    assert.equal(prepared.stateMeta['version'], '1');
    assert.equal(recipeGuidanceDigest(id).length, 64);
  }
  assert.equal(prepareRecipeRunMeta('origin', { source: 'chat' }), undefined);

  for (const [kind, meta, pattern] of [
    ['orchestrator', { recipe: 'unknown-recipe' }, /unknown recipe/],
    ['orchestrator', { recipe: 'council' }, /conflicts with meta\.recipe/],
    ['orchestrator', { phase: 'bogus' }, /invalid phase 'bogus'/],
    ['orchestrator', { recipeVersion: '99' }, /unsupported recipe version '99'/],
    ['swarm', { workerCount: 0 }, /meta\.workerCount must be a positive integer/],
    ['council', { channel: '   ' }, /meta\.channel must be a non-empty string/],
    ['map-reduce', { shardCount: 1.5 }, /meta\.shardCount must be a positive integer/],
  ] as const) {
    assert.throws(
      () => prepareRecipeRunMeta(kind, meta),
      (error: unknown) => {
        assert.ok(error instanceof RecipeGuidanceError);
        assert.match(error.message, pattern);
        assert.equal(error.code, 'INVALID_STATE');
        assert.ok(error.nextStep.length > 0);
        assert.ok(error.requiredTool.length > 0);
        assert.ok(error.skillUri.startsWith('skill://dirijen/'));
        return true;
      },
    );
  }
});

test('recipe guidance validates state meta phases, arguments, and terminal closure', () => {
  const valid = {
    recipe: 'orchestrator',
    version: '1',
    phase: 'planning',
    startedAt: '2026-01-01T00:00:00Z',
  };
  assert.doesNotThrow(() =>
    validateRecipeStatePut({
      rootId: 'run_1',
      key: recipeMetaKey('run_1'),
      value: valid,
      runKind: 'orchestrator',
      runMeta: { recipe: 'orchestrator' },
    }),
  );
  assert.throws(
    () =>
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { ...valid, phase: 'invented' },
        runKind: 'orchestrator',
        runMeta: { recipe: 'orchestrator' },
      }),
    (error: unknown) =>
      error instanceof RecipeGuidanceError &&
      /invalid phase 'invented'/.test(error.message) &&
      error.requiredTool === 'agent_state' &&
      error.skillUri === 'skill://dirijen/dirijen-recipe-orchestrator/SKILL.md',
  );
  assert.throws(
    () =>
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { recipe: 'council', version: '1', phase: 'rounds' },
        runKind: 'orchestrator',
        runMeta: { recipe: 'orchestrator' },
      }),
    /cannot change recipe/,
  );
  assert.throws(
    () =>
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { recipe: 'orchestrator', version: '1', phase: 'planning' },
        existingValue: { phase: 'closed' },
        runKind: 'orchestrator',
        runMeta: { recipe: 'orchestrator' },
      }),
    /closed and cannot transition/,
  );
  assert.throws(
    () =>
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { recipe: 'orchestrator', version: '1' },
        runKind: 'orchestrator',
        runMeta: { recipe: 'orchestrator' },
      }),
    /requires a phase/,
  );
  // Unrelated state keys are ignored even on a recipe run.
  assert.doesNotThrow(() =>
    validateRecipeStatePut({
      rootId: 'run_1',
      key: 'recipe:run_1:task:1',
      value: { any: 'shape' },
      runKind: 'orchestrator',
      runMeta: { recipe: 'orchestrator' },
    }),
  );
});

test('recipe guardrails persist run meta/state and map to actionable MCP errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-recipe-guidance-'));
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir, cwd: dir });
  try {
    const run = await service.runs.create({
      cwd: dir,
      kind: 'orchestrator',
      title: 'Ship API',
      meta: { recipe: 'orchestrator', recipeVersion: '1', task: 'ship-api' },
      deadlineAt: 10_000,
    });
    assert.equal(run.meta?.['recipe'], 'orchestrator');
    assert.equal(run.meta?.['recipeVersion'], '1');
    assert.equal(run.meta?.['skillDigest'], RECIPE_GUIDANCE.orchestrator.skillDigest);

    const metaEntry = await service.state.get(run.id, recipeMetaKey(run.id));
    assert.ok(metaEntry);
    const metaValue = metaEntry.value as Record<string, unknown>;
    assert.equal(metaValue['recipe'], 'orchestrator');
    assert.equal(metaValue['version'], '1');
    assert.equal(metaValue['phase'], 'planning');
    assert.equal(metaValue['task'], 'ship-api');
    assert.equal(metaValue['skillDigest'], RECIPE_GUIDANCE.orchestrator.skillDigest);

    await assert.rejects(
      () =>
        service.state.put(run.id, recipeMetaKey(run.id), {
          recipe: 'orchestrator',
          version: '1',
          phase: 'teleported',
        }),
      (error: unknown) => {
        assert.ok(error instanceof RecipeGuidanceError);
        const mapped = mapErrorToMcp(error, { method: 'state.put' });
        assert.equal(mapped.code, 'INVALID_STATE');
        assert.equal(mapped.requiredTool, 'agent_state');
        assert.equal(mapped.skillUri, 'skill://dirijen/dirijen-recipe-orchestrator/SKILL.md');
        assert.match(mapped.nextStep ?? '', /agent_state/);
        return true;
      },
    );

    const closed = await service.runs.update(run.id, {
      meta: { ...(run.meta ?? {}), phase: 'closed', outcome: 'completed' },
    });
    assert.equal(closed.meta?.['phase'], 'closed');
    const closedEntry = await service.state.get(run.id, recipeMetaKey(run.id));
    assert.equal(
      closedEntry?.value !== undefined ? (closedEntry.value as Record<string, unknown>)['phase'] : undefined,
      'closed',
    );

    await assert.rejects(
      () =>
        service.runs.update(run.id, {
          meta: { ...(closed.meta ?? {}), phase: 'reviewing' },
        }),
      (error: unknown) =>
        error instanceof RecipeGuidanceError && /closed and cannot transition/.test(error.message),
    );
    await assert.rejects(
      () =>
        service.runs.update(run.id, {
          meta: { ...(closed.meta ?? {}), phase: 'teleported' },
        }),
      /invalid phase 'teleported'/,
    );
    await assert.rejects(
      () =>
        service.runs.create({
          cwd: dir,
          kind: 'council',
          meta: { recipe: 'council', recipeVersion: '1', rounds: -1 },
        }),
      /meta\.rounds must be a positive integer/,
    );

    const participantId = run.id as ParticipantId;
    assert.equal(participantId, run.id);
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recipe guardrails close metadata on runs.close, emit recipe.step.updated, and block delete', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-recipe-close-'));
  const service = createCoordService({ path: join(dir, 'coord.db'), stateDir: dir, cwd: dir });
  try {
    const run = await service.runs.create({
      cwd: dir,
      kind: 'orchestrator',
      meta: { recipe: 'orchestrator', recipeVersion: '1', phase: 'planning' },
    });
    const metaKey = `recipe:${run.id}:meta`;
    await service.state.put(run.id, metaKey, {
      recipe: 'orchestrator',
      version: '1',
      phase: 'awaiting_workers',
    });
    const stepEvents = await service.journal.read({ rootId: run.id, types: ['recipe.step.updated'] });
    assert.ok(stepEvents.events.length >= 2);

    await assert.rejects(
      () => service.state.delete(run.id, metaKey),
      (error: unknown) => error instanceof RecipeGuidanceError && /cannot be deleted/.test(error.message),
    );

    await service.runs.close(run.id, 'completed');
    const afterClose = await service.state.get(run.id, metaKey);
    assert.equal((afterClose?.value as Record<string, unknown> | undefined)?.['phase'], 'closed');

    await assert.rejects(
      () =>
        service.state.put(run.id, metaKey, {
          recipe: 'orchestrator',
          version: '1',
          phase: 'planning',
        }),
      (error: unknown) => error instanceof RecipeGuidanceError,
    );
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

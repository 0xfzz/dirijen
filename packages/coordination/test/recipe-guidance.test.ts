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
    assert.ok(spec);
    const prepared = prepareRecipeRunMeta(id, { recipe: id, recipeVersion: '1' });
    assert.ok(prepared);
    assert.equal(prepared.recipeId, id);
    assert.equal(prepared.meta['recipe'], id);
    assert.equal(prepared.meta['recipeVersion'], '1');
    assert.equal(prepared.meta['skillDigest'], spec.skillDigest);
    assert.deepEqual(prepared.meta['recipePhases'], spec.phases);
    assert.equal(prepared.meta['recipeInitialPhase'], spec.initialPhase);
    assert.equal(prepared.stateMeta['phase'], spec.initialPhase);
    assert.equal(prepared.stateMeta['version'], '1');
    assert.equal(recipeGuidanceDigest(id).length, 64);
  }
  assert.equal(prepareRecipeRunMeta('origin', { source: 'chat' }), undefined);

  for (const [kind, meta, pattern] of [
    ['council', { recipe: 'unknown-recipe' }, /unknown recipe/],
    ['council', { recipe: 'workflow' }, /conflicts with meta\.recipe/],
    ['council', { phase: 'bogus' }, /invalid phase 'bogus'/],
    ['council', { recipeVersion: '99' }, /unsupported recipe version '99'/],
    ['council', { rounds: 0 }, /meta\.rounds must be a positive integer/],
    ['workflow', { channel: '   ' }, /meta\.channel must be a non-empty string/],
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
    recipe: 'council',
    version: '1',
    phase: 'setup',
    startedAt: '2026-01-01T00:00:00Z',
  };
  assert.doesNotThrow(() =>
    validateRecipeStatePut({
      rootId: 'run_1',
      key: recipeMetaKey('run_1'),
      value: valid,
      runKind: 'council',
      runMeta: { recipe: 'council' },
    }),
  );
  assert.throws(
    () =>
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { ...valid, phase: 'invented' },
        runKind: 'council',
        runMeta: { recipe: 'council' },
      }),
    (error: unknown) =>
      error instanceof RecipeGuidanceError &&
      /invalid phase 'invented'/.test(error.message) &&
      error.requiredTool === 'agent_state' &&
      error.skillUri === 'skill://dirijen/dirijen-recipe-council/SKILL.md',
  );
  assert.throws(
    () =>
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { recipe: 'workflow', version: '1', phase: 'rounds' },
        runKind: 'council',
        runMeta: { recipe: 'council' },
      }),
    /cannot change recipe/,
  );
  assert.throws(
    () =>
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { recipe: 'council', version: '1', phase: 'setup' },
        existingValue: { phase: 'closed' },
        runKind: 'council',
        runMeta: { recipe: 'council' },
      }),
    /closed and cannot transition/,
  );
  assert.throws(
    () =>
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { recipe: 'council', version: '1' },
        runKind: 'council',
        runMeta: { recipe: 'council' },
      }),
    /requires a phase/,
  );
  // Unrelated state keys are ignored even on a recipe run.
  assert.doesNotThrow(() =>
    validateRecipeStatePut({
      rootId: 'run_1',
      key: 'recipe:run_1:task:1',
      value: { any: 'shape' },
      runKind: 'council',
      runMeta: { recipe: 'council' },
    }),
  );
});

test('recipe guardrails persist run meta/state and map to actionable MCP errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-recipe-guidance-'));
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir, cwd: dir });
  try {
    const councilSpec = RECIPE_GUIDANCE['council'];
    assert.ok(councilSpec);
    const run = await service.runs.create({
      cwd: dir,
      kind: 'council',
      title: 'Ship API',
      meta: { recipe: 'council', recipeVersion: '1', topic: 'ship-api' },
      deadlineAt: 10_000,
    });
    assert.equal(run.meta?.['recipe'], 'council');
    assert.equal(run.meta?.['recipeVersion'], '1');
    assert.equal(run.meta?.['skillDigest'], councilSpec.skillDigest);
    assert.deepEqual(run.meta?.['recipePhases'], councilSpec.phases);
    assert.equal(run.meta?.['recipeInitialPhase'], councilSpec.initialPhase);

    const metaEntry = await service.state.get(run.id, recipeMetaKey(run.id));
    assert.ok(metaEntry);
    const metaValue = metaEntry.value as Record<string, unknown>;
    assert.equal(metaValue['recipe'], 'council');
    assert.equal(metaValue['version'], '1');
    assert.equal(metaValue['phase'], 'setup');
    assert.equal(metaValue['topic'], 'ship-api');
    assert.equal(metaValue['skillDigest'], councilSpec.skillDigest);

    await assert.rejects(
      () =>
        service.state.put(run.id, recipeMetaKey(run.id), {
          recipe: 'council',
          version: '1',
          phase: 'teleported',
        }),
      (error: unknown) => {
        assert.ok(error instanceof RecipeGuidanceError);
        const mapped = mapErrorToMcp(error, { method: 'state.put' });
        assert.equal(mapped.code, 'INVALID_STATE');
        assert.equal(mapped.requiredTool, 'agent_state');
        assert.equal(mapped.skillUri, 'skill://dirijen/dirijen-recipe-council/SKILL.md');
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
          meta: { ...(closed.meta ?? {}), phase: 'rounds' },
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
      kind: 'workflow',
      meta: { recipe: 'workflow', recipeVersion: '1', phase: 'planning' },
    });
    const metaKey = `recipe:${run.id}:meta`;
    await service.state.put(run.id, metaKey, {
      recipe: 'workflow',
      version: '1',
      phase: 'running',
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
          recipe: 'workflow',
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

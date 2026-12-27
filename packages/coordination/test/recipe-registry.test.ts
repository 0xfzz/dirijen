import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createCompositeSkillAssetLoader,
  createSkillRegistry,
  createStaticSkillAssetLoader,
} from '@dirijen/runtime';
import {
  CoordError,
  coordDbPath,
  createCoordService,
  createRecipeRegistry,
  RECIPE_GUIDANCE,
  RECIPE_MAX_REFERENCES,
  type RecipeProvider,
} from '../src/index.ts';

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `dirijen-${prefix}-`));
}

test('recipe registry enforces tiers, caps, reserved ids, symlinks, and providers', () => {
  const dir = tempDir('recipe-registry');
  const stateDir = join(dir, 'state');
  const cwd = join(dir, 'workspace');
  mkdirSync(cwd, { recursive: true });
  try {
    const registry = createRecipeRegistry({ stateDir, defaultCwd: cwd });
    const builtin = registry.list(cwd);
    assert.equal(builtin.length, 4);
    assert.deepEqual(
      new Set(builtin.map((entry) => entry.id)),
      new Set(['council', 'pair-review', 'map-reduce', 'workflow']),
    );
    assert.ok(builtin.every((entry) => entry.source === 'builtin' && entry.editable === false));
    assert.equal(
      builtin.some((entry) => entry.id === 'orchestrator' || entry.id === 'swarm'),
      false,
    );

    const created = registry.upsert(
      'security-audit',
      {
        name: 'Security Audit',
        description: 'Audit a repository with live context.',
        body: '# Audit\n\nRun {{recipe_id}} in {{run_id}}.',
        phases: ['scoping', 'checks', 'closed'],
        references: [{ path: 'references/checklist.md', content: 'Check {{root_id}}' }],
        viewerKind: 'default',
        defaultMaxCostTier: 'frontier',
      },
      'user',
      cwd,
    );
    assert.equal(created.source, 'user');
    assert.equal(created.editable, true);
    assert.equal(created.skillName, 'dirijen-recipe-security-audit');
    assert.match(created.skillDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual(created.phases, ['scoping', 'checks', 'closed']);
    assert.equal(created.initialPhase, 'scoping');
    assert.equal(created.defaultMaxCostTier, 'frontier');
    assert.ok(created.skillMd.includes('name: dirijen-recipe-security-audit'));
    assert.ok(existsSync(join(stateDir, 'recipes', 'security-audit', 'SKILL.md')));
    assert.ok(existsSync(join(stateDir, 'recipes', 'security-audit', 'recipe.json')));
    assert.equal(existsSync(join(stateDir, 'recipes', 'security-audit', 'references', 'checklist.md')), true);
    assert.equal(registry.get('security-audit', cwd)?.source, 'user');
    assert.equal(registry.guidanceFor('security-audit', cwd)?.defaultMaxCostTier, 'frontier');

    // Updates rewrite files, update digest, and prune stale references.
    const updated = registry.upsert(
      'security-audit',
      {
        name: 'Security Audit',
        description: 'Audit v2.',
        body: 'Updated {{recipe_id}}',
        phases: ['scoping', 'review', 'closed'],
        initialPhase: 'review',
        version: '2',
        references: [{ path: 'references/other.md', content: 'Other {{cwd}}' }],
      },
      'user',
      cwd,
    );
    assert.equal(updated.version, '2');
    assert.equal(updated.initialPhase, 'review');
    assert.notEqual(updated.skillDigest, created.skillDigest);
    assert.equal(
      existsSync(join(stateDir, 'recipes', 'security-audit', 'references', 'checklist.md')),
      false,
    );
    assert.equal(existsSync(join(stateDir, 'recipes', 'security-audit', 'references', 'other.md')), true);

    const rejects = (fn: () => unknown, pattern: RegExp) =>
      assert.throws(fn, (error: unknown) => error instanceof CoordError && pattern.test(error.message));
    rejects(
      () =>
        registry.upsert(
          'council',
          { name: 'x', description: 'x', body: 'x', phases: ['a', 'closed'] },
          'user',
          cwd,
        ),
      /reserved/,
    );
    rejects(
      () =>
        registry.upsert(
          'bad-pass',
          { name: 'x', description: 'x', body: '{{unknown_key}}', phases: ['a', 'closed'] },
          'user',
          cwd,
        ),
      /unknown skill template placeholder/,
    );
    rejects(
      () =>
        registry.upsert(
          'no-closed',
          { name: 'x', description: 'x', body: 'x', phases: ['a', 'b'] },
          'user',
          cwd,
        ),
      /closed/,
    );
    rejects(
      () =>
        registry.upsert(
          'dup-phases',
          { name: 'x', description: 'x', body: 'x', phases: ['a', 'a', 'closed'] },
          'user',
          cwd,
        ),
      /unique/,
    );
    rejects(
      () =>
        registry.upsert(
          'too-many-refs',
          {
            name: 'x',
            description: 'x',
            body: 'x',
            phases: ['a', 'closed'],
            references: Array.from({ length: RECIPE_MAX_REFERENCES + 1 }, (_, i) => ({
              path: `references/r${i}.md`,
              content: 'ref',
            })),
          },
          'user',
          cwd,
        ),
      /at most/,
    );
    rejects(
      () =>
        registry.upsert(
          'Bad_ID',
          { name: 'x', description: 'x', body: 'x', phases: ['a', 'closed'] },
          'user',
          cwd,
        ),
      /invalid recipe id/,
    );

    // Workspace tier isolation and cost-tier caps.
    rejects(
      () =>
        registry.upsert(
          'ws-frontier',
          {
            name: 'Workspace',
            description: 'Untrusted default.',
            body: 'x',
            phases: ['a', 'closed'],
            defaultMaxCostTier: 'frontier',
          },
          'workspace',
          cwd,
        ),
      /frontier/,
    );
    rejects(
      () =>
        registry.upsert(
          'security-audit',
          { name: 'Shadow', description: 'shadow', body: 'x', phases: ['a', 'closed'] },
          'workspace',
          cwd,
        ),
      /shadow/,
    );
    const ws = registry.upsert(
      'ws-recipe',
      {
        name: 'Workspace Recipe',
        description: 'Safe workspace recipe.',
        body: 'WS {{recipe_id}}',
        phases: ['one', 'closed'],
      },
      'workspace',
      cwd,
    );
    assert.equal(ws.source, 'workspace');
    assert.equal(ws.defaultMaxCostTier, 'standard');
    assert.equal(registry.get('ws-recipe', cwd)?.source, 'workspace');
    assert.equal(registry.remove('ws-recipe', 'workspace', cwd), true);
    assert.equal(registry.get('ws-recipe', cwd), undefined);
    assert.equal(registry.remove('ws-recipe', 'workspace', cwd), false);
    rejects(() => registry.remove('council', 'user', cwd), /cannot be removed/);

    // Plugin providers are tier `plugin`, non-editable, and cannot shadow built-ins.
    const provider: RecipeProvider = {
      id: 'acme',
      list: () => [
        {
          id: 'plugin-recipe',
          name: 'Plugin Recipe',
          description: 'Contributed by a plugin.',
          body: 'Plugin body {{recipe_id}}',
          phases: ['go', 'closed'],
          viewerKind: 'workflow-canvas',
        },
        {
          id: 'council',
          name: 'Shadow Builtin',
          description: 'Must be ignored.',
          body: 'ignored',
          phases: ['go', 'closed'],
        },
      ],
    };
    const dispose = registry.registerProvider(provider);
    const pluginDef = registry.get('plugin-recipe', cwd);
    assert.equal(pluginDef?.source, 'plugin');
    assert.equal(pluginDef?.editable, false);
    assert.equal(pluginDef?.viewerKind, 'workflow-canvas');
    assert.equal(registry.get('council', cwd)?.source, 'builtin');
    assert.equal(
      registry.list(cwd).some((entry) => entry.id === 'council' && entry.name === 'Shadow Builtin'),
      false,
    );
    rejects(
      () =>
        registry.upsert(
          'plugin-recipe',
          { name: 'Workspace Shadow', description: 'no', body: 'x', phases: ['a', 'closed'] },
          'workspace',
          cwd,
        ),
      /shadow/,
    );
    dispose();
    assert.equal(registry.get('plugin-recipe', cwd), undefined);

    // Symlinked recipe directories and sidecars fail closed.
    const outside = join(dir, 'outside-recipe');
    mkdirSync(outside, { recursive: true });
    writeFileSync(
      join(outside, 'SKILL.md'),
      '---\nname: dirijen-recipe-linked\ndescription: Linked.\n---\nBody\n',
      'utf8',
    );
    mkdirSync(join(stateDir, 'recipes'), { recursive: true });
    symlinkSync(outside, join(stateDir, 'recipes', 'linked'), 'dir');
    assert.equal(registry.get('linked', cwd), undefined);
    assert.equal(
      registry.list(cwd).some((entry) => entry.id === 'linked'),
      false,
    );
    rejects(
      () =>
        registry.upsert(
          'linked',
          { name: 'Linked', description: 'x', body: 'x', phases: ['a', 'closed'] },
          'user',
          cwd,
        ),
      /symlink/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recipe registry feeds skills surface: user recipes indexed, workspace recipes loaded but not indexed', async () => {
  const dir = tempDir('recipe-skills');
  const stateDir = join(dir, 'state');
  const cwd = join(dir, 'workspace');
  mkdirSync(cwd, { recursive: true });
  try {
    const registry = createRecipeRegistry({ stateDir, defaultCwd: cwd });
    registry.upsert(
      'user-recipe',
      {
        name: 'User Recipe',
        description: 'User tier.',
        body: 'User {{recipe_id}}',
        phases: ['go', 'closed'],
      },
      'user',
      cwd,
    );
    registry.upsert(
      'ws-recipe',
      {
        name: 'Workspace Recipe',
        description: 'Workspace tier.',
        body: 'WS {{recipe_id}}',
        phases: ['go', 'closed'],
      },
      'workspace',
      cwd,
    );
    const skills = createSkillRegistry(
      createCompositeSkillAssetLoader({
        base: createStaticSkillAssetLoader([]),
        dynamic: registry.asSkillAssetLoader(),
      }),
    );
    const context = { cwd, recipe: 'user-recipe' };
    const list = await skills.list(context);
    assert.deepEqual(
      new Set(list.map((entry) => entry.name)),
      new Set(['dirijen-recipe-user-recipe', 'dirijen-recipe-ws-recipe']),
    );
    const renderedUser = await skills.get('dirijen-recipe-user-recipe', context);
    assert.ok(renderedUser);
    assert.equal(renderedUser.kind, 'recipe');
    assert.match(renderedUser.skillFile.content, /User user-recipe/);
    const renderedWorkspace = await skills.get('dirijen-recipe-ws-recipe', {
      cwd,
      recipe: 'ws-recipe',
    });
    assert.ok(renderedWorkspace);
    assert.match(renderedWorkspace.skillFile.content, /WS ws-recipe/);

    const index = await skills.buildIndexBlock({ cwd });
    assert.ok(index.includes('name="dirijen-recipe-user-recipe"'));
    assert.equal(index.includes('name="dirijen-recipe-ws-recipe"'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareRecipeRun promotes origin, reuses, rolls over, and conflicts on live runs', async () => {
  const dir = tempDir('recipe-run');
  const stateDir = join(dir, 'state');
  const cwd = join(dir, 'workspace');
  mkdirSync(cwd, { recursive: true });
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir, cwd });
  try {
    const origin = await service.ensureOriginRun({ sessionId: 'ses_flow', cwd });
    assert.equal(service.store.getRun(origin.id)?.kind, 'origin');
    const prepared = await service.prepareRecipeRun('ses_flow', 'council', { cwd });
    assert.equal(prepared.runId, origin.id, 'promotes the origin run in place (zero split-brain)');
    assert.equal(prepared.created, false);
    assert.equal(prepared.promoted, true);
    assert.deepEqual(prepared.phases, RECIPE_GUIDANCE['council']?.phases);
    assert.equal(prepared.initialPhase, 'setup');
    assert.equal(prepared.viewerKind, 'default');
    const run = service.store.getRun(origin.id);
    assert.equal(run?.kind, 'council');
    assert.equal(run?.meta?.['recipe'], 'council');
    assert.equal(run?.meta?.['recipeVersion'], '1');
    assert.deepEqual(run?.meta?.['recipePhases'], RECIPE_GUIDANCE['council']?.phases);
    assert.equal(run?.meta?.['recipeInitialPhase'], 'setup');
    assert.equal(typeof run?.meta?.['skillDigest'], 'string');
    const stateMeta = await service.state.get(origin.id, `recipe:${origin.id}:meta`);
    assert.equal((stateMeta?.value as Record<string, unknown> | undefined)?.['phase'], 'setup');
    assert.equal(service.store.listRunsByOriginSessionId('ses_flow').length, 1);

    const reused = await service.prepareRecipeRun('ses_flow', 'council', { cwd });
    assert.equal(reused.runId, prepared.runId);
    assert.equal(reused.created, false);
    assert.equal(reused.promoted, false);

    // Different recipe with no live workers rolls over to a fresh run.
    const rolled = await service.prepareRecipeRun('ses_flow', 'workflow', { cwd });
    assert.notEqual(rolled.runId, prepared.runId);
    assert.equal(rolled.created, true);
    assert.equal(rolled.promoted, false);
    assert.equal(rolled.initialPhase, 'planning');
    assert.equal(service.store.getRun(prepared.runId)?.state, 'completed');
    assert.equal(service.store.getRun(rolled.runId)?.kind, 'workflow');
    const rebound = await service.ensureOriginRun({ sessionId: 'ses_flow', cwd });
    assert.equal(rebound.id, rolled.runId);

    // Live workers / pending asks fail closed with ACTIVE_RECIPE_RUN.
    const now = Date.now();
    service.store.putParticipant({
      id: 'p_worker' as never,
      address: 'agent:p_worker' as never,
      rootId: rolled.runId,
      parentId: rolled.runId,
      depth: 1,
      role: 'worker',
      sessionId: null,
      adapterId: null,
      model: null,
      cwd,
      state: 'running',
      turnCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    await assert.rejects(
      () => service.prepareRecipeRun('ses_flow', 'council', { cwd }),
      (error: unknown) => error instanceof CoordError && error.code === 'ACTIVE_RECIPE_RUN',
    );
    // Complete the worker and add a pending ask: still conflicts.
    const worker = service.store.getParticipant('p_worker' as never);
    assert.ok(worker);
    service.store.putParticipant({ ...worker, state: 'completed', updatedAt: now + 1 });
    service.store.insertMessage({
      id: 'msg_q' as never,
      from: 'agent:p_worker' as never,
      to: `agent:${rolled.runId}` as never,
      rootId: rolled.runId,
      kind: 'question',
      status: 'pending',
      body: 'Proceed?',
      createdAt: now + 2,
      resolvedAt: null,
    });
    await assert.rejects(
      () => service.prepareRecipeRun('ses_flow', 'council', { cwd }),
      (error: unknown) => error instanceof CoordError && error.code === 'ACTIVE_RECIPE_RUN',
    );
    await service.runs.close(rolled.runId, 'completed');
    const fresh = await service.prepareRecipeRun('ses_flow', 'council', { cwd });
    assert.equal(fresh.created, true);
    assert.notEqual(fresh.runId, rolled.runId);
    assert.equal(fresh.promoted, false);

    // Unknown recipe ids fail closed.
    await assert.rejects(
      () => service.prepareRecipeRun('ses_flow', 'NeverExists', { cwd }),
      (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
    );
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareRecipeRun pins custom recipe snapshot across edits and deletion', async () => {
  const dir = tempDir('recipe-pin');
  const stateDir = join(dir, 'state');
  const cwd = join(dir, 'workspace');
  mkdirSync(cwd, { recursive: true });
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir, cwd });
  try {
    const first = service.recipes.upsert(
      'release-check',
      {
        name: 'Release Check',
        description: 'Custom release flow.',
        body: 'Verify {{recipe_id}}',
        phases: ['prep', 'verify', 'closed'],
        version: '1',
      },
      'user',
      cwd,
    );
    const prepared = await service.prepareRecipeRun('ses_custom', 'release-check', { cwd });
    assert.equal(prepared.promoted, true);
    assert.equal(prepared.source, 'user');
    assert.deepEqual(prepared.phases, ['prep', 'verify', 'closed']);
    assert.equal(prepared.skillDigest, first.skillDigest);

    // Edit the recipe mid-run: pinned meta must keep the active run working.
    service.recipes.upsert(
      'release-check',
      {
        name: 'Release Check',
        description: 'Changed flow.',
        body: 'Changed {{recipe_id}}',
        phases: ['alpha', 'beta', 'closed'],
        version: '2',
      },
      'user',
      cwd,
    );
    const reusedAfterEdit = await service.prepareRecipeRun('ses_custom', 'release-check', { cwd });
    assert.equal(reusedAfterEdit.runId, prepared.runId);
    assert.deepEqual(reusedAfterEdit.phases, ['prep', 'verify', 'closed'], 'pinned phases win');
    assert.equal(reusedAfterEdit.version, '1');
    assert.equal(reusedAfterEdit.skillDigest, first.skillDigest);

    await service.state.put(prepared.runId, `recipe:${prepared.runId}:meta`, {
      recipe: 'release-check',
      version: '1',
      phase: 'verify',
    });
    await assert.rejects(
      () =>
        service.state.put(prepared.runId, `recipe:${prepared.runId}:meta`, {
          recipe: 'release-check',
          version: '1',
          phase: 'alpha',
        }),
      /invalid phase 'alpha'/,
    );

    // Delete the custom recipe mid-run: active run still validates pinned state.
    assert.ok(existsSync(join(stateDir, 'recipes', 'release-check', 'recipe.json')));
    service.recipes.remove('release-check', 'user', cwd);
    assert.equal(service.recipes.get('release-check', cwd), undefined);
    await service.state.put(prepared.runId, `recipe:${prepared.runId}:meta`, {
      recipe: 'release-check',
      version: '1',
      phase: 'verify',
    });
    const reusedAfterDelete = await service.prepareRecipeRun('ses_custom', 'release-check', { cwd });
    assert.equal(reusedAfterDelete.runId, prepared.runId);
    assert.deepEqual(reusedAfterDelete.phases, ['prep', 'verify', 'closed']);
    // New sessions cannot mention the deleted recipe.
    await assert.rejects(
      () => service.prepareRecipeRun('ses_other', 'release-check', { cwd }),
      /unknown recipe/,
    );

    // State meta content is pinned and closed transitions still work.
    await service.runs.close(prepared.runId, 'completed');
    const closedMeta = await service.state.get(prepared.runId, `recipe:${prepared.runId}:meta`);
    assert.equal((closedMeta?.value as Record<string, unknown> | undefined)?.['phase'], 'closed');
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workspace recipe metadata is pinned when run cwd differs from service cwd', async () => {
  const dir = tempDir('recipe-cwd-scope');
  const stateDir = join(dir, 'state');
  const serviceCwd = join(dir, 'service-cwd');
  const workspaceCwd = join(dir, 'workspace-cwd');
  mkdirSync(serviceCwd, { recursive: true });
  mkdirSync(workspaceCwd, { recursive: true });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    stateDir,
    cwd: serviceCwd,
  });
  try {
    service.recipes.upsert(
      'ws-audit',
      {
        name: 'Workspace Audit',
        description: 'Workspace-local recipe',
        body: '# Audit\n\nRun {{recipe_id}}.',
        phases: ['inspect', 'closed'],
      },
      'workspace',
      workspaceCwd,
    );
    await service.ensureOriginRun({ sessionId: 'ses_ws', cwd: workspaceCwd });
    const prepared = await service.prepareRecipeRun('ses_ws', 'ws-audit', { cwd: workspaceCwd });
    assert.deepEqual(prepared.phases, ['inspect', 'closed']);
    const run = service.store.getRun(prepared.runId);
    assert.deepEqual(run?.meta?.['recipePhases'], ['inspect', 'closed']);
    assert.equal(run?.meta?.['recipe'], 'ws-audit');
    assert.equal(typeof run?.meta?.['skillDigest'], 'string');
    await service.state.put(prepared.runId, `recipe:${prepared.runId}:meta`, {
      recipe: 'ws-audit',
      version: '1',
      phase: 'inspect',
    });
    await service.runs.close(prepared.runId, 'completed');
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recipe registry rejects symlinked intermediate directories and honors injected fs ports strictly', () => {
  const dir = tempDir('recipe-symlink-chain');
  const stateDir = join(dir, 'state');
  const cwd = join(dir, 'workspace');
  const outside = join(dir, 'outside');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(outside, { recursive: true });
  try {
    const registry = createRecipeRegistry({ stateDir, defaultCwd: cwd });
    symlinkSync(outside, join(cwd, '.dirijen'), 'dir');
    assert.throws(
      () =>
        registry.upsert(
          'escaped',
          { name: 'Escaped', description: 'Should not write', body: '# No', phases: ['setup', 'closed'] },
          'workspace',
          cwd,
        ),
      /symlink/,
    );
    assert.equal(existsSync(join(outside, 'recipes', 'escaped')), false);

    // Injected port with only readFileSafe must not fall back to host writes.
    const fakeFs = {
      readFileSafe: () => {
        throw new Error('ENOENT');
      },
      readFileSync: () => {
        throw new Error('ENOENT');
      },
      writeFileSync: () => {},
      rmSync: () => {},
      mkdirSync: () => {},
      lstatSync: () => null,
      readdirSync: () => [],
      existsSync: () => false,
      copyFileSync: () => {},
      chmodSync: () => {},
      renameSync: () => {},
      unlinkSync: () => {},
      readJsonFileSync: () => ({}),
      writeJsonAtomic: async () => {},
    };
    const injected = createRecipeRegistry({ stateDir, defaultCwd: cwd, fs: fakeFs });
    injected.upsert(
      'port-only',
      { name: 'Port Only', description: 'Fake port', body: '# No', phases: ['setup', 'closed'] },
      'user',
      cwd,
    );
    assert.equal(
      existsSync(join(stateDir, 'recipes', 'port-only', 'SKILL.md')),
      false,
      'no real host path was touched by an injected fake port',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

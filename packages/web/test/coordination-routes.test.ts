import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Address, coordDbPath, createCoordService, type ParticipantId } from '@dirijen/coordination';
import { createServerHookPipeline, type HookPayloadFor } from '@dirijen/web-sdk/server';
import { Hono } from 'hono';
import { createClientState } from '../src/server/client-state.ts';
import { HttpError } from '../src/server/http.ts';
import { createPluginClientState } from '../src/server/plugins/readonly-ports.ts';
import { createCoordinationRoutesModule } from '../src/server/routes/coordination.ts';
import { boot, post } from './helpers.ts';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

test('Wave 3 web server: runs CRUD + close, P10 state CAS, channel send, recipe events & hooks', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'dirijen-w3-repo-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'README.md'), '# W3\n', 'utf8');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');

  const b = await boot();
  t.after(() => b.dispose());

  const firedHooks: string[] = [];
  b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeCatalogUpsert'>>(
    'coord.beforeCatalogUpsert',
    async (payload, next) => {
      firedHooks.push(`beforeCatalogUpsert:${payload.id}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.afterCatalogUpsert'>>(
    'coord.afterCatalogUpsert',
    async (payload, next) => {
      firedHooks.push(`afterCatalogUpsert:${payload.entry.id}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeRunCreate'>>(
    'coord.beforeRunCreate',
    async (payload, next) => {
      firedHooks.push('beforeRunCreate');
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.afterRunCreate'>>(
    'coord.afterRunCreate',
    async (payload, next) => {
      firedHooks.push(`afterRunCreate:${payload.run.id}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.onRunClosed'>>(
    'coord.onRunClosed',
    async (payload, next) => {
      firedHooks.push(`onRunClosed:${payload.run.id}:${payload.run.state}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeStateWrite'>>(
    'coord.beforeStateWrite',
    async (payload, next) => {
      firedHooks.push(`beforeStateWrite:${payload.key}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.afterStateWrite'>>(
    'coord.afterStateWrite',
    async (payload, next) => {
      firedHooks.push(`afterStateWrite:${payload.entry.key}:v${payload.entry.version}`);
      return next(payload);
    },
  );

  // Catalog PUT + GET + POST recommend
  const upsertRes = await b.call('/api/coordination/catalog/w3-worker', {
    method: 'PUT',
    body: JSON.stringify({
      adapterId: 'demo',
      model: null,
      costTier: 'economy',
      capabilities: ['implement', 'review'],
      goodFor: 'Testing catalog routes',
    }),
  });
  assert.equal(upsertRes.status, 200);
  const getCat = await b.call('/api/coordination/catalog/w3-worker');
  assert.equal(getCat.status, 200);
  assert.equal(getCat.body.profile?.id, 'w3-worker');
  const recCat = await b.call(
    '/api/coordination/catalog/recommend',
    post({ capabilities: ['review'], maxCostTier: 'standard' }),
  );
  assert.equal(recCat.status, 200);
  assert.ok(Array.isArray(recCat.body.recommendations));

  // Runs CRUD + headless snapshot
  const createRun = await b.call(
    '/api/coordination/runs',
    post({ cwd: repo, kind: 'council', title: 'Architecture Council' }),
  );
  assert.equal(createRun.status, 201);
  const rootId = createRun.body.run.id as string;
  assert.equal(createRun.body.run.kind, 'council');

  const listRuns = await b.call('/api/coordination/runs?kind=council&state=active');
  assert.equal(listRuns.status, 200);
  assert.equal(listRuns.body.runs.length, 1);

  const getRunSnap = await b.call(`/api/coordination/runs/${rootId}`);
  assert.equal(getRunSnap.status, 200);
  assert.equal(getRunSnap.body.run?.id, rootId);
  assert.equal(getRunSnap.body.stateEntries.length, 1);
  assert.equal(getRunSnap.body.stateEntries[0].key, `recipe:${rootId}:meta`);
  assert.equal(getRunSnap.body.stateEntries[0].value.recipe, 'council');
  assert.equal(getRunSnap.body.stateEntries[0].value.phase, 'setup');

  const patchRun = await b.call(`/api/coordination/runs/${rootId}`, {
    method: 'PATCH',
    body: JSON.stringify({ title: 'Updated Council' }),
  });
  assert.equal(patchRun.status, 200);
  assert.equal(patchRun.body.run.title, 'Updated Council');

  // P10 Run Store GET/PUT/CAS-409/DELETE
  const putState1 = await b.call(`/api/coordination/runs/${rootId}/state/ballot.round`, {
    method: 'PUT',
    body: JSON.stringify({ value: { round: 1 }, expectedVersion: 0 }),
  });
  assert.equal(putState1.status, 200);
  assert.equal(putState1.body.entry.version, 1);

  const casConflict = await b.call(`/api/coordination/runs/${rootId}/state/ballot.round`, {
    method: 'PUT',
    body: JSON.stringify({ value: { round: 2 }, expectedVersion: 0 }),
  });
  assert.equal(casConflict.status, 409);
  assert.equal(casConflict.body.error?.code, 'VERSION_CONFLICT');

  const getState = await b.call(`/api/coordination/runs/${rootId}/state/ballot.round`);
  assert.equal(getState.status, 200);
  assert.equal(getState.body.entry?.value?.round, 1);

  // Shared channel send
  const sendChannel = await b.call(
    '/api/coordination/send',
    post({
      to: 'channel:council',
      rootId,
      kind: 'notice',
      body: 'Proposal ready for vote',
      meta: { round: 1 },
    }),
  );
  assert.equal(sendChannel.status, 200);
  assert.equal(sendChannel.body.message.to, 'channel:council');

  // Recipe events validation
  const badEvent = await b.call(
    `/api/coordination/runs/${rootId}/events`,
    post({ type: 'participant.settled', data: {} }),
  );
  assert.equal(badEvent.status, 400);

  const goodEvent = await b.call(
    `/api/coordination/runs/${rootId}/events`,
    post({ type: 'recipe.council.round.started', data: { round: 1 } }),
  );
  assert.equal(goodEvent.status, 201);
  assert.equal(goodEvent.body.event.type, 'recipe.council.round.started');

  const delState = await b.call(`/api/coordination/runs/${rootId}/state/ballot.round?expectedVersion=1`, {
    method: 'DELETE',
  });
  assert.equal(delState.status, 200);
  assert.equal(delState.body.deleted, true);

  const closeRun = await b.call(
    `/api/coordination/runs/${rootId}/close`,
    post({ state: 'cancelled', reason: 'done_test' }),
  );
  assert.equal(closeRun.status, 200);
  assert.equal(closeRun.body.run.state, 'cancelled');

  assert.ok(firedHooks.includes('beforeCatalogUpsert:w3-worker'));
  assert.ok(firedHooks.includes('afterCatalogUpsert:w3-worker'));
  assert.ok(firedHooks.includes('beforeRunCreate'));
  assert.ok(firedHooks.includes(`afterRunCreate:${rootId}`));
  assert.ok(firedHooks.includes('beforeStateWrite:ballot.round'));
  assert.ok(firedHooks.includes('afterStateWrite:ballot.round:v1'));
  assert.ok(firedHooks.includes(`onRunClosed:${rootId}:cancelled`));
});

test('Wave 3 readonly ports & workspace diff/dryRun/cancel hooks', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-w3-unit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  git(dir, 'init', '-b', 'main', repo);
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'a.txt'), 'v1\n', 'utf8');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');

  const hooks = createServerHookPipeline();
  const observed: string[] = [];
  hooks.use<HookPayloadFor<'coord.beforeCancel'>>('coord.beforeCancel', async (payload, next) => {
    observed.push(`beforeCancel:${payload.participant.id}`);
    return next(payload);
  });
  hooks.use<HookPayloadFor<'coord.afterCancel'>>('coord.afterCancel', async (payload, next) => {
    observed.push(`afterCancel:${payload.participant.id}`);
    return next(payload);
  });
  hooks.use<HookPayloadFor<'coord.onSettled'>>('coord.onSettled', async (payload, next) => {
    observed.push(`onSettled:${payload.participant.id}:${payload.source}`);
    return next(payload);
  });

  const service = createCoordService({
    path: coordDbPath(stateDir),
    stateDir,
    hooks: {
      onSettled: async (p) => {
        await hooks.run('coord.onSettled', { participant: p.participant, source: p.source });
      },
      beforeCancel: async (p) => {
        const res = await hooks.run('coord.beforeCancel', {
          participant: p.participant,
          ...(p.reason !== undefined ? { reason: p.reason } : {}),
          ...(p.cascade !== undefined ? { cascade: p.cascade } : {}),
        });
        return (res as { cancel?: boolean }).cancel ? { cancel: true, reason: 'hook' } : undefined;
      },
      afterCancel: async (p) => {
        await hooks.run('coord.afterCancel', {
          participant: p.participant,
          ...(p.reason !== undefined ? { reason: p.reason } : {}),
        });
      },
    },
  });
  const clientState = await createClientState(stateDir);
  clientState.setCoordinationService(service);
  t.after(async () => {
    await clientState.close();
    await service.close();
  });

  const readonlyState = createPluginClientState(clientState);
  assert.ok(Object.isFrozen(readonlyState));
  assert.ok(readonlyState.coordination !== undefined);

  const run = await service.runs.create({ cwd: repo, kind: 'workflow', title: 'Diff Test' });
  await service.state.put(run.id, 'k1', { ok: true }, { updatedBy: run.id });
  await service.mailbox.send({
    from: `agent:${run.id}` as Address,
    to: 'channel:workers' as Address,
    rootId: run.id,
    kind: 'notice',
    body: 'Channel check',
  });

  assert.equal((await readonlyState.coordination.runs()).length, 1);
  assert.equal((await readonlyState.coordination.getRun(run.id))?.id, run.id);
  assert.equal((await readonlyState.coordination.stateEntries(run.id)).length, 2);
  assert.equal((await readonlyState.coordination.channelMessages(run.id, 'workers')).length, 1);

  await service.catalog.upsert({
    id: 'w3-git',
    title: 'W3 Git',
    adapterId: 'local',
    model: null,
    costTier: 'economy',
    capabilities: ['implement'],
    goodFor: 'Git test',
    priority: 1,
    enabled: true,
  });
  const coordLease = await service.authority.issue({
    subjectId: run.id,
    kind: 'coordinator',
    rootId: run.id,
    depth: 0,
  });
  const worker = await service.participants.spawn(
    {
      profileId: 'w3-git',
      cwd: repo,
      rootId: run.id,
      parentId: run.id,
      role: 'implementer',
      workspaceMode: 'isolated',
      deferPrompt: true,
    },
    coordLease.claims,
  );
  assert.ok(worker.workspace !== undefined);
  writeFileSync(join(worker.workspace.worktreePath, 'b.txt'), 'hello diff\n', 'utf8');

  const app = new Hono();
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, code: err.code }, err.status as 400);
    throw err;
  });
  createCoordinationRoutesModule(service, hooks).register(app, {} as never);

  const diffRes = await app.request(`/api/coordination/participants/${worker.id}/diff?stat=1`);
  assert.equal(diffRes.status, 200);
  const diffJson = (await diffRes.json()) as { untracked: string[]; worktreePath: string };
  assert.ok(diffJson.untracked.includes('b.txt'));

  const dryRes = await app.request(`/api/coordination/participants/${worker.id}/integrate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ strategy: 'merge', dryRun: true }),
  });
  assert.equal(dryRes.status, 200);
  const dryJson = (await dryRes.json()) as { status: string; dryRun?: boolean };
  assert.equal(dryJson.dryRun, true);
  assert.equal(dryJson.status, 'integrated');

  // Verify cancel hooks fired cleanly when cancelling worker
  await service.participants.cancel(worker.id as ParticipantId, 'cleanup');
  assert.ok(observed.includes(`beforeCancel:${worker.id}`));
  assert.ok(observed.includes(`afterCancel:${worker.id}`));
  assert.ok(observed.includes(`onSettled:${worker.id}:cancel`));
});

test('web server recipes CRUD routes fire hooks and session run lookup resolves active-first else latest', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-w7-recipes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const b = await boot();
  t.after(() => b.dispose());

  const hookCalls: string[] = [];
  b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeRecipeUpsert'>>(
    'coord.beforeRecipeUpsert',
    async (payload, next) => {
      hookCalls.push(`beforeUpsert:${payload.id}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.afterRecipeUpsert'>>(
    'coord.afterRecipeUpsert',
    async (payload, next) => {
      hookCalls.push(`afterUpsert:${payload.recipe.id}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeRecipeRemove'>>(
    'coord.beforeRecipeRemove',
    async (payload, next) => {
      hookCalls.push(`beforeRemove:${payload.id}`);
      return next(payload);
    },
  );

  const recipeBody = {
    name: 'Route Audit',
    description: 'Audit route recipes',
    body: 'Audit {{run_id}}.',
    phases: ['scan', 'report', 'closed'],
    references: [{ path: 'references/notes.md', content: 'Use {{root_id}}.' }],
    scope: 'user',
  };
  const putRes = await b.call('/api/coordination/recipes/route-audit', {
    method: 'PUT',
    body: JSON.stringify(recipeBody),
  });
  assert.equal(putRes.status, 200, JSON.stringify(putRes.body));
  assert.equal(putRes.body.recipe.id, 'route-audit');
  assert.equal(putRes.body.recipe.source, 'user');
  assert.equal(putRes.body.recipe.editable, true);
  assert.deepEqual(hookCalls, ['beforeUpsert:route-audit', 'afterUpsert:route-audit']);

  const listRes = await b.call('/api/coordination/recipes?scope=user');
  assert.equal(listRes.status, 200);
  assert.equal(
    listRes.body.recipes.some((r: { id: string }) => r.id === 'route-audit'),
    true,
  );
  const builtinList = await b.call('/api/coordination/recipes?scope=builtin');
  assert.equal(builtinList.status, 400);

  const builtinGet = await b.call('/api/coordination/recipes/council');
  assert.equal(builtinGet.status, 200);
  assert.equal(builtinGet.body.recipe.source, 'builtin');

  const missing = await b.call('/api/coordination/recipes/no-such-route-recipe');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error?.code, 'RECIPE_NOT_FOUND');

  const reserved = await b.call('/api/coordination/recipes/council', {
    method: 'PUT',
    body: JSON.stringify({ ...recipeBody, name: 'Shadow' }),
  });
  assert.equal(reserved.status, 400);
  assert.equal(reserved.body.error?.code, 'INVALID_BODY');

  const delRes = await b.call('/api/coordination/recipes/route-audit?scope=user', { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.body.removed, true);
  assert.deepEqual(hookCalls, [
    'beforeUpsert:route-audit',
    'afterUpsert:route-audit',
    'beforeUpsert:council',
    'beforeRemove:route-audit',
  ]);
  const delAgain = await b.call('/api/coordination/recipes/route-audit?scope=user', { method: 'DELETE' });
  assert.equal(delAgain.status, 404);
  assert.equal(delAgain.body.error?.code, 'RECIPE_NOT_FOUND');

  // Session run resolution: active run first, else latest; `/runs/:sessionId` alias.
  const create1 = await b.call(
    '/api/coordination/runs',
    post({ cwd: dir, kind: 'workflow', originSessionId: 'ses_alias_lookup' }),
  );
  assert.equal(create1.status, 201, JSON.stringify(create1.body));
  const root1 = create1.body.run.id as string;
  const byActive = await b.call('/api/coordination/runs/ses_alias_lookup');
  assert.equal(byActive.status, 200);
  assert.equal(byActive.body.run?.id, root1);
  const sessionRun = await b.call('/api/coordination/sessions/ses_alias_lookup/run');
  assert.equal(sessionRun.status, 200);
  assert.equal(sessionRun.body.rootId, root1);

  const closed1 = await b.call(`/api/coordination/runs/${root1}/close`, post({ state: 'completed' }));
  assert.equal(closed1.status, 200, JSON.stringify(closed1.body));
  const latestClosed = await b.call('/api/coordination/runs/ses_alias_lookup');
  assert.equal(latestClosed.status, 200);
  assert.equal(latestClosed.body.run?.id, root1);
});

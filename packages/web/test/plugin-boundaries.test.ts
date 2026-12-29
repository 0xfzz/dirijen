import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import type { PluginSource } from '../src/server/plugins/discovery.ts';
import { createFsPluginStorage, userPluginsDirFromSources } from '../src/server/plugins/storage.ts';
import { runAfterHook, runBeforeHook } from '../src/server/routes/hook-seams.ts';
import { demoSpec } from './fixtures/spec.ts';

async function writePlugin(root: string, manifest: Record<string, unknown>, code: string): Promise<void> {
  const dir = join(root, String(manifest['id']));
  await mkdir(join(dir, 'dist'), { recursive: true });
  await writeFile(join(dir, 'dirijen.plugin.json'), JSON.stringify(manifest));
  await writeFile(join(dir, 'dist/server.mjs'), code);
}

test('plugin middleware cannot shadow the control plane; plugin ctx has read-only services; new hooks fire', async (t) => {
  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-bound-plugins-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-bound-state-'));
  t.after(async () => {
    await rm(pluginsRoot, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });

  await writePlugin(
    pluginsRoot,
    {
      id: 'boundary',
      displayName: 'Boundary',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['wire:override', 'wire:routes', 'hooks:core'],
    },
    `
export function onStart(ctx) {
  const mutators = ['deleteWorkspace', 'deletePane', 'createWorkspace', 'updatePane', 'onDeleted'];
  const leaked = mutators.filter((m) => typeof ctx.clientState[m] === 'function');
  if (typeof ctx.auth.login === 'function' || typeof ctx.auth.logout === 'function') leaked.push('auth');
  const blocked = [];
  for (const p of ['/api/auth', '/api/plugins', '/api/plugins/other']) {
    try { ctx.routes.use(p, async (c) => c.text('x', 418)); } catch (e) { blocked.push(e.code); }
  }
  ctx.routes.use('/', async (c, next) => {
    if (c.req.path === '/api/health') return c.text('teapot', 418);
    await next();
  });
  ctx.hooks.use('workspace.beforeCreate', async (p) => (p.body.name === 'vetoed' ? { ...p, cancel: true, reason: 'nope' } : p));
  ctx.hooks.use('workspace.afterDelete', async (p) => {
    ctx.scopedDb.set('afterDelete', p.workspaceId);
    return p;
  });
  ctx.scopedDb.set('report', { leaked, blocked, hasReadOnly: typeof ctx.clientState.listWorkspaces === 'function' });
}
`,
  );

  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    adapterSpecs: [demoSpec({ fast: true, noPermission: true })],
    pluginSources: [{ type: 'workspace', dir: pluginsRoot } satisfies PluginSource],
  });
  t.after(() => server.close());

  const { createPluginScopedDb } = await import('../src/server/plugins/scoped-db.ts');
  const { openWebDatabase } = await import('../src/server/state/sqlite-db.ts');
  const webDb = await openWebDatabase(stateDir);
  t.after(() => webDb.close());
  const scoped = createPluginScopedDb(webDb.db, 'boundary');

  assert.deepEqual(scoped.get('report'), {
    leaked: [],
    blocked: ['CAPABILITY_DENIED', 'CAPABILITY_DENIED', 'CAPABILITY_DENIED'],
    hasReadOnly: true,
  });

  // Catch-all middleware intercepts host routes but never the control plane.
  assert.equal((await fetch(`${server.url}/api/health`)).status, 418);
  assert.equal((await fetch(`${server.url}/api/plugins`)).status, 200);

  const post = (path: string, body: unknown) =>
    fetch(`${server.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  assert.equal((await post('/api/workspaces', { name: 'vetoed' })).status, 400);
  const created = (await (await post('/api/workspaces', { name: 'ok' })).json()) as { id: string };
  assert.ok(created.id);
  const del = await fetch(`${server.url}/api/workspaces/${created.id}`, { method: 'DELETE' });
  assert.equal(del.status, 204);
  assert.equal(scoped.get('afterDelete'), created.id);
});

test('hook seams: before cancels/merges, after merges, both no-op without a pipeline', async () => {
  const hooks = createServerHookPipeline();
  hooks.use('workspace.beforeCreate', async (p: { body: { name: string } }) =>
    p.body.name === 'bad' ? { ...p, cancel: true } : { ...p, body: { name: `${p.body.name}!` } },
  );
  const denial = { status: 409, code: 'INVALID_STATE', reason: 'blocked' };
  await assert.rejects(
    runBeforeHook(hooks, 'workspace.beforeCreate', { body: { name: 'bad' } }, denial),
    (e: { status: number; message: string }) => e.status === 409 && e.message === 'blocked',
  );
  const out = await runBeforeHook(hooks, 'workspace.beforeCreate', { body: { name: 'a' } }, denial);
  assert.equal(out.body.name, 'a!');
  assert.deepEqual(
    await runBeforeHook(undefined, 'workspace.beforeCreate', { body: { name: 'ok' } }, denial),
    { body: { name: 'ok' } },
  );
  const workspace = { id: 'ws_1', name: 'ok', createdAt: 0 };
  assert.deepEqual(await runAfterHook(undefined, 'workspace.afterCreate', { workspace }), { workspace });
});

test('plugin storage is rooted at the configured user dir and never removes the root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-storage-'));
  const src = await mkdtemp(join(tmpdir(), 'dirijen-storage-src-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(src, { recursive: true, force: true });
  });
  await writeFile(join(src, 'a.txt'), 'a');

  const storage = createFsPluginStorage(root);
  const target = storage.targetFor('p1');
  assert.equal(target, join(root, 'p1'));
  assert.equal(await storage.exists(join(root, 'p1')), false);
  await storage.install(src, join(root, 'p1'));
  assert.equal(await storage.exists(join(root, 'p1')), true);
  assert.equal(await storage.uninstall(src), false);
  assert.equal(await storage.uninstall(root), false);
  assert.equal(await storage.uninstall(join(root, 'p1')), true);
  assert.ok(await stat(root));
  assert.equal(createFsPluginStorage(null).targetFor('p1'), null);
  assert.equal(
    userPluginsDirFromSources([
      { type: 'workspace', dir: '/w' },
      { type: 'user', dir: '/u' },
    ]),
    '/u',
  );
});

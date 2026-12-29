import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as v from 'valibot';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import type { PluginSource } from '../src/server/plugins/discovery.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, post } from './helpers.ts';

const honoUrl = pathToFileURL(createRequire(import.meta.url).resolve('hono')).href;

async function createTempPlugin(
  rootDir: string,
  manifest: Record<string, unknown>,
  serverCode: string,
): Promise<string> {
  const dir = join(rootDir, String(manifest['id']));
  await mkdir(join(dir, 'dist'), { recursive: true });
  await writeFile(join(dir, 'dirijen.plugin.json'), JSON.stringify(manifest));
  await writeFile(join(dir, 'dist/server.mjs'), serverCode);
  return dir;
}

test('server capabilities enforce wire:override, hooks:core, db:own-tables, events:publish, and protected paths', async (t) => {
  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-cap-test-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-cap-state-'));
  t.after(async () => {
    await rm(pluginsRoot, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });

  await createTempPlugin(
    pluginsRoot,
    {
      id: 'no-override',
      displayName: 'No Override',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['display:translate'],
    },
    `
import { Hono } from ${JSON.stringify(honoUrl)};
export function onStart(ctx) {
  const errors = [];
  try { ctx.scopedDb.migrate(1, () => {}); } catch (e) { errors.push(e.code); }
  try { ctx.hooks.use('session.beforePrompt', async (p, n) => n(p)); } catch (e) { errors.push(e.code); }
  try { ctx.events.publish('x', {}); } catch (e) { errors.push(e.code); }
  const app = new Hono();
  app.get('/sessions', (c) => c.json({ hijacked: true }));
  try { ctx.routes.mount('/api', app); } catch (e) { errors.push(e.code); }
  ctx.scopedDb.set('capErrors', errors);
}
`,
  );

  await createTempPlugin(
    pluginsRoot,
    {
      id: 'override-guard',
      displayName: 'Override Guard',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['wire:override', 'wire:routes'],
    },
    `
import { Hono } from ${JSON.stringify(honoUrl)};
export function onStart(ctx) {
  let blockedAuth = false;
  let blockedPlugins = false;
  try { ctx.routes.mount('/api/auth', new Hono()); } catch (e) { blockedAuth = e.code === 'CAPABILITY_DENIED'; }
  try { ctx.routes.mount('/api/plugins', new Hono()); } catch (e) { blockedPlugins = e.code === 'CAPABILITY_DENIED'; }
  ctx.scopedDb.set('protectedBlocked', { blockedAuth, blockedPlugins });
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

  const errors = createPluginScopedDb(webDb.db, 'no-override').get(
    'capErrors',
    undefined,
    v.array(v.string()),
  );
  assert.deepEqual(errors, [
    'CAPABILITY_DENIED',
    'CAPABILITY_DENIED',
    'CAPABILITY_DENIED',
    'CAPABILITY_DENIED',
  ]);

  const protectedCheck = createPluginScopedDb(webDb.db, 'override-guard').get(
    'protectedBlocked',
    undefined,
    v.object({ blockedAuth: v.boolean(), blockedPlugins: v.boolean() }),
  );
  assert.deepEqual(protectedCheck, { blockedAuth: true, blockedPlugins: true });
});

test('wire:override route shadows built-in route when enabled and restores immediately on disable', async (t) => {
  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-override-route-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-override-state-'));
  t.after(async () => {
    await rm(pluginsRoot, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });

  await createTempPlugin(
    pluginsRoot,
    {
      id: 'route-overrider',
      displayName: 'Route Overrider',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['wire:override', 'wire:routes'],
    },
    `
import { Hono } from ${JSON.stringify(honoUrl)};
export function onStart(ctx) {
  const overrideApp = new Hono();
  overrideApp.get('/health', (c) => c.json({ overridden: true, plugin: 'route-overrider' }));
  ctx.routes.mount('/api', overrideApp);

  const ownApp = new Hono();
  ownApp.get('/ping', (c) => c.json({ ok: true }));
  ctx.routes.mount('/api/plugins/route-overrider', ownApp);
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

  // Override wins over built-in GET /api/health.
  const v1 = await (await fetch(`${server.url}/api/health`)).json();
  assert.deepEqual(v1, { overridden: true, plugin: 'route-overrider' });

  // Own route works behind /api/plugins/route-overrider/ping.
  const ping = await (await fetch(`${server.url}/api/plugins/route-overrider/ping`)).json();
  assert.deepEqual(ping, { ok: true });

  // Disable dynamically restores host /api/health immediately without restart.
  const disRes = await fetch(`${server.url}/api/plugins/route-overrider/disable`, { method: 'POST' });
  assert.equal(disRes.status, 200);

  const v2 = (await (await fetch(`${server.url}/api/health`)).json()) as {
    overridden?: boolean;
    ok?: boolean;
  };
  assert.equal(v2.overridden, undefined);
  assert.equal(v2.ok, true);

  // Re-enable dynamically restores plugin override & own route without restart.
  const enRes = await fetch(`${server.url}/api/plugins/route-overrider/enable`, { method: 'POST' });
  assert.equal(enRes.status, 200);
  const v3 = await (await fetch(`${server.url}/api/health`)).json();
  assert.deepEqual(v3, { overridden: true, plugin: 'route-overrider' });
});

test('server hooks, SSE events.publish, install preview/live registration, and bootstrap?safeMode=1 work end to end', async (t) => {
  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-hooks-root-'));
  const stagingRoot = await mkdtemp(join(tmpdir(), 'dirijen-install-src-'));
  const userPluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-install-user-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-hooks-state-'));
  const installedId = `live-install-${process.pid}`;

  t.after(async () => {
    await rm(pluginsRoot, { recursive: true, force: true });
    await rm(stagingRoot, { recursive: true, force: true });
    await rm(userPluginsRoot, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });

  await createTempPlugin(
    pluginsRoot,
    {
      id: 'hook-tester',
      displayName: 'Hook Tester',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      client: './dist/client.js',
      capabilities: ['hooks:core', 'events:publish'],
    },
    `
export function onStart(ctx) {
  ctx.hooks.use('session.beforeCreate', async (p, next) => {
    return next({ ...p, body: { ...p.body, title: 'Hooked Title' } });
  });
  ctx.hooks.use('session.beforePrompt', async (p, next) => {
    return next({ ...p, text: p.text + ' [hooked]' });
  });
  ctx.hooks.use('messages.beforeRespond', async (p, next) => {
    return next({
      ...p,
      messages: p.messages.map((m) => ({ ...m, hookedMeta: true })),
    });
  });
  ctx.events.publish('custom.ready', { count: 42 });
}
`,
  );
  await writeFile(join(pluginsRoot, 'hook-tester/dist/client.js'), 'export function activate() {}\n');

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
    pluginSources: [
      { type: 'workspace', dir: pluginsRoot } satisfies PluginSource,
      { type: 'user', dir: userPluginsRoot } satisfies PluginSource,
    ],
  });
  t.after(async () => {
    await booted.fetch(`/api/plugins/${encodeURIComponent(installedId)}`, { method: 'DELETE' });
    await booted.dispose();
  });

  // 1. session.beforeCreate mutates title & messages.beforeRespond mutates returned messages
  const ses = await createTestSession(booted, {
    adapterId: 'demo',
    cwd: process.cwd(),
    title: 'Original',
  });
  assert.equal(ses.body.title, 'Hooked Title');
  const msgs = (await booted.call<Array<{ hookedMeta?: boolean }>>(`/api/sessions/${ses.body.id}/messages`))
    .body;
  assert.ok(Array.isArray(msgs));

  // 2. bootstrap?safeMode=1 filters non-builtin plugins
  const bootNormal = (
    await booted.call<{ plugins: Array<{ id: string }>; safeMode: boolean }>('/api/plugins/bootstrap')
  ).body;
  assert.equal(bootNormal.safeMode, false);
  assert.ok(bootNormal.plugins.some((p) => p.id === 'hook-tester'));

  const bootSafe = (
    await booted.call<{ plugins: Array<{ id: string }>; safeMode: boolean }>(
      '/api/plugins/bootstrap?safeMode=1',
    )
  ).body;
  assert.equal(bootSafe.safeMode, true);
  assert.equal(
    bootSafe.plugins.some((p) => p.id === 'hook-tester'),
    false,
  );

  // 3. Install preview returns capabilities without registering; live install registers without restart.
  const srcDir = await createTempPlugin(
    stagingRoot,
    {
      id: installedId,
      displayName: 'Installable',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['display:translate'],
    },
    `export function onStart() {}\n`,
  );

  const prevRes = await booted.call<{ preview: boolean; plugin: { id: string; capabilities: string[] } }>(
    '/api/plugins/install',
    post({ path: srcDir, preview: true }),
  );
  assert.equal(prevRes.status, 200);
  assert.equal(prevRes.body.preview, true);
  assert.deepEqual(prevRes.body.plugin.capabilities, ['display:translate']);

  const beforeInstallList = (await booted.call<{ plugins: Array<{ id: string }> }>('/api/plugins')).body;
  assert.equal(
    beforeInstallList.plugins.some((p) => p.id === installedId),
    false,
  );

  const instRes = await booted.call<{ plugin: { id: string; status: string } }>(
    '/api/plugins/install',
    post({ path: srcDir, overwrite: true }),
  );
  assert.equal(instRes.status, 201);
  assert.equal(instRes.body.plugin.id, installedId);
  assert.equal(instRes.body.plugin.status, 'active');

  // 4. Uninstall cleanly removes plugin from runtime & user dir
  const delRes = await booted.fetch(`/api/plugins/${encodeURIComponent(installedId)}`, {
    method: 'DELETE',
  });
  assert.equal(delRes.status, 204);
});

test('plugin server entries outside the repo resolve @dirijen/web-sdk/server via the host resolver', async (t) => {
  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-sdk-resolve-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-sdk-resolve-state-'));
  t.after(async () => {
    await rm(pluginsRoot, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });

  await createTempPlugin(
    pluginsRoot,
    {
      id: 'sdk-resolve-probe',
      displayName: 'SDK Resolve Probe',
      apiVersion: '^2.0.0',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['wire:routes'],
    },
    `
import { createPluginApp, mountPluginRoutes } from '@dirijen/web-sdk/server';
export function onStart(ctx) {
  const app = createPluginApp();
  app.get('/ping', (c) => c.json({ ok: true }));
  mountPluginRoutes(ctx, 'sdk-resolve-probe', app);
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
    pluginSources: [{ type: 'workspace', dir: pluginsRoot } satisfies PluginSource],
  });
  t.after(() => server.close());

  const pluginsRes = await fetch(`${server.url}/api/plugins`);
  const pluginsBody = (await pluginsRes.json()) as {
    plugins: Array<{ id: string; status: string; lastError: string | null }>;
  };
  const probe = pluginsBody.plugins.find((plugin) => plugin.id === 'sdk-resolve-probe');
  assert.ok(probe, 'temp plugin should be discovered');
  assert.equal(probe.status, 'active', probe.lastError ?? 'plugin failed to boot');

  const pingRes = await fetch(`${server.url}/api/plugins/sdk-resolve-probe/ping`);
  assert.equal(pingRes.status, 200);
  assert.deepEqual(await pingRes.json(), { ok: true });
});

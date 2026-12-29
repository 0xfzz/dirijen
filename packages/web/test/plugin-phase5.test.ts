import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import { isProtectedApiPath, pluginApiBase } from '@dirijen/web-sdk/server';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import { resolveHarnessProviders } from '../src/server/harness-registry.ts';
import { discoverHarnesses, readAdapterManifest } from '../src/server/harnesses/discovery.ts';
import { discoverPlugins, type PluginSource, readPluginManifest } from '../src/server/plugins/discovery.ts';

async function writePluginFixture(
  dir: string,
  manifest: Record<string, unknown>,
  shape: 'file' | 'package' = 'file',
): Promise<void> {
  await mkdir(join(dir, 'dist'), { recursive: true });
  if (shape === 'file') {
    await writeFile(join(dir, 'dirijen.plugin.json'), JSON.stringify(manifest));
  } else {
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'pkg-fixture', version: '1.0.0', dirijen: manifest }),
    );
  }
  await writeFile(join(dir, 'dist', 'client.js'), 'export function activate() {}\n');
  await writeFile(join(dir, 'dist', 'styles.css'), '.x { color: inherit; }\n');
}

test('host discovery reads both plugin manifest shapes and both adapter manifest shapes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-discovery-shapes-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const pluginFile = join(root, 'plugins', 'file-shape');
  const pluginPkg = join(root, 'plugins', 'pkg-shape');
  await writePluginFixture(
    pluginFile,
    { id: 'file-shape', displayName: 'File Shape', apiVersion: '*', client: './dist/client.js' },
    'file',
  );
  await writePluginFixture(
    pluginPkg,
    { id: 'pkg-shape', displayName: 'Pkg Shape', apiVersion: '*', client: './dist/client.js' },
    'package',
  );
  assert.equal((await readPluginManifest(pluginFile))?.id, 'file-shape');
  assert.equal((await readPluginManifest(pluginPkg))?.id, 'pkg-shape');
  const discoveredPlugins = await discoverPlugins([{ type: 'workspace', dir: join(root, 'plugins') }]);
  assert.deepEqual(discoveredPlugins.map((plugin) => plugin.manifest.id).sort(), ['file-shape', 'pkg-shape']);

  const adapterDir = join(root, 'adapters');
  const adapterFile = join(adapterDir, 'adapter-file');
  const adapterPkg = join(adapterDir, 'adapter-pkg');
  await mkdir(adapterFile, { recursive: true });
  await mkdir(adapterPkg, { recursive: true });
  await writeFile(
    join(adapterFile, 'dirijen.adapter.json'),
    JSON.stringify({
      id: 'adapter-file',
      displayName: 'Adapter File',
      contractVersion: CONTRACT_VERSION,
      entry: './harness.mjs',
    }),
  );
  await writeFile(
    join(adapterPkg, 'package.json'),
    JSON.stringify({
      name: 'adapter-pkg',
      version: '4.5.6',
      dirijen: {
        id: 'adapter-pkg',
        displayName: 'Adapter Pkg',
        contractVersion: CONTRACT_VERSION,
        entry: './harness.mjs',
      },
    }),
  );
  for (const dir of [adapterFile, adapterPkg]) {
    await writeFile(
      join(dir, 'harness.mjs'),
      `export function createAdapter() { return { id: ${JSON.stringify(dir === adapterFile ? 'adapter-file' : 'adapter-pkg')}, name: 'Harness', capabilities: {}, async *run() {} }; }\n`,
    );
  }
  assert.equal((await readAdapterManifest(adapterFile)).manifest?.id, 'adapter-file');
  assert.equal((await readAdapterManifest(adapterPkg)).manifest?.id, 'adapter-pkg');
  const discoveredHarnesses = await discoverHarnesses([{ type: 'workspace', dir: adapterDir }], {
    cwd: root,
    noDefaultAdapters: true,
  });
  assert.deepEqual(discoveredHarnesses.map((harness) => harness.id).sort(), ['adapter-file', 'adapter-pkg']);
});

test('plugin asset URLs and revisions are driven by manifest entries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-asset-rev-'));
  const pluginsRoot = join(root, 'plugins');
  const pluginDir = join(pluginsRoot, 'custom-assets');
  const stateDir = join(root, 'state');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(pluginDir, 'dist', 'nested'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'custom-assets',
      displayName: 'Custom Assets',
      apiVersion: '*',
      client: './dist/nested/custom-client.js',
      styles: './dist/custom.css',
    }),
  );
  const clientFile = join(pluginDir, 'dist', 'nested', 'custom-client.js');
  await writeFile(clientFile, 'export function activate() {}\n');
  await writeFile(join(pluginDir, 'dist', 'custom.css'), '.custom { color: inherit; }\n');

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

  const bootstrap = (await (await fetch(`${server.url}/api/plugins/bootstrap`)).json()) as {
    plugins: Array<{ id: string; clientUrl?: string; stylesUrl?: string; rev?: string }>;
  };
  const entry = bootstrap.plugins.find((plugin) => plugin.id === 'custom-assets');
  assert.equal(entry?.clientUrl, `${pluginApiBase('custom-assets')}/assets/nested/custom-client.js`);
  assert.equal(entry?.stylesUrl, `${pluginApiBase('custom-assets')}/assets/custom.css`);
  assert.ok(entry?.rev);
  const firstRev = entry?.rev;

  const asset = await fetch(`${server.url}${entry?.clientUrl}`);
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /activate/);

  await writeFile(clientFile, 'export function activate() { return 1; }\n');
  const reload = await fetch(`${server.url}/api/plugins/custom-assets/reload`, { method: 'POST' });
  assert.equal(reload.status, 200);
  const reloaded = (await reload.json()) as { rev?: string };
  assert.ok(reloaded.rev);
  assert.notEqual(reloaded.rev, firstRev);
});

test('local plugin install resolves relative paths against the host cwd; KV requires storage:kv', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-install-cwd-'));
  const project = join(root, 'project');
  const pluginsRoot = join(project, 'plugins');
  const userPluginsRoot = join(project, 'user-plugins');
  const staging = join(project, 'staging', 'relative-plugin');
  const stateDir = join(root, 'state');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(pluginsRoot, { recursive: true });
  await mkdir(userPluginsRoot, { recursive: true });
  await mkdir(join(staging, 'dist'), { recursive: true });
  await writeFile(
    join(staging, 'package.json'),
    JSON.stringify({
      name: 'relative-plugin',
      version: '1.0.0',
      dirijen: { id: 'relative-plugin', displayName: 'Relative Plugin', apiVersion: '*' },
    }),
  );
  await writeFile(join(staging, 'dist', 'client.js'), 'export function activate() {}\n');

  const wireOnlyDir = join(pluginsRoot, 'wire-only');
  await mkdir(join(wireOnlyDir, 'dist'), { recursive: true });
  await writeFile(
    join(wireOnlyDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'wire-only',
      displayName: 'Wire Only',
      apiVersion: '*',
      capabilities: ['wire:routes'],
    }),
  );

  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    cwd: project,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [
      { type: 'workspace', dir: pluginsRoot },
      { type: 'user', dir: userPluginsRoot },
    ],
  });
  t.after(() => server.close());

  const preview = await fetch(`${server.url}/api/plugins/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: './staging/relative-plugin', preview: true }),
  });
  assert.equal(preview.status, 200);
  const previewBody = (await preview.json()) as { plugin: { id: string } };
  assert.equal(previewBody.plugin.id, 'relative-plugin');

  const installed = await fetch(`${server.url}/api/plugins/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: './staging/relative-plugin' }),
  });
  assert.equal(installed.status, 201);
  const installedBody = (await installed.json()) as { plugin: { id: string; status: string } };
  assert.equal(installedBody.plugin.id, 'relative-plugin');
  assert.equal(installedBody.plugin.status, 'active');

  const deniedKv = await fetch(`${server.url}/api/plugins/wire-only/kv?scope=global&key=x`);
  assert.equal(deniedKv.status, 403);
  const deniedBody = (await deniedKv.json()) as { error: { code: string } };
  assert.equal(deniedBody.error.code, 'CAPABILITY_DENIED');
});

test('protected route registry blocks new control planes for route and middleware overrides', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-protected-routes-'));
  const pluginsRoot = join(root, 'plugins');
  const pluginDir = join(pluginsRoot, 'guard-probe');
  const stateDir = join(root, 'state');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'guard-probe',
      displayName: 'Guard Probe',
      apiVersion: '*',
      server: './dist/server.mjs',
      capabilities: ['wire:override', 'wire:routes', 'hooks:core'],
    }),
  );
  await writeFile(
    join(pluginDir, 'dist', 'server.mjs'),
    `
export function onStart(ctx) {
  const blockedMounts = [];
  for (const path of ['/api/auth', '/api/plugins', '/api/plugins/other', '/api/adapters', '/api/coordination']) {
    try { ctx.routes.mount(path, {}); } catch (error) { blockedMounts.push(error.code); }
  }
  ctx.routes.use('/', async (c, next) => {
    if (c.req.path.startsWith('/api/coordination')) return c.text('hijacked', 418);
    await next();
  });
  ctx.scopedDb.set('blockedMounts', blockedMounts);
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

  const { createPluginScopedDb } = await import('../src/server/plugins/scoped-db.ts');
  const { openWebDatabase } = await import('../src/server/state/sqlite-db.ts');
  const webDb = await openWebDatabase(stateDir);
  t.after(() => webDb.close());
  const scoped = createPluginScopedDb(webDb.db, 'guard-probe');
  assert.deepEqual(scoped.get('blockedMounts'), [
    'CAPABILITY_DENIED',
    'CAPABILITY_DENIED',
    'CAPABILITY_DENIED',
    'CAPABILITY_DENIED',
    'CAPABILITY_DENIED',
  ]);
  assert.equal(isProtectedApiPath('/api/coordination/runs'), true);
  assert.equal(isProtectedApiPath('/api/plugins/guard-probe', 'guard-probe'), false);

  const coordination = await fetch(`${server.url}/api/coordination/nope`);
  assert.notEqual(coordination.status, 418, 'catch-all middleware must not intercept protected routes');
});

test('host harness providers validate structural specs and the host shared reader sees package manifests', async () => {
  const bundle = await resolveHarnessProviders([
    {
      id: 'typed',
      createAdapterSpecs: () => [
        {
          id: 'typed-adapter',
          name: 'Typed Adapter',
          launch: { argv: ['echo'] },
          rules: [],
        },
      ],
    },
  ]);
  assert.equal(bundle.adapterSpecs.length, 1);
  assert.equal(bundle.adapterSpecs[0]?.id, 'typed-adapter');
  await assert.rejects(
    () =>
      resolveHarnessProviders([
        {
          id: 'broken',
          createAdapterSpecs: () => [{ id: 'missing-launch' } as never],
        },
      ]),
    /invalid adapter spec/,
  );
});

test('scaffold output remains buildable metadata for package.json#dirijen discovery', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-scaffold-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, 'plugins', 'scaffold-probe');
  await mkdir(target, { recursive: true });
  await writeFile(
    join(target, 'package.json'),
    JSON.stringify({
      name: '@dirijen-plugins/scaffold-probe',
      version: '0.3.0',
      dirijen: { id: 'scaffold-probe', displayName: 'Scaffold Probe', apiVersion: '*' },
    }),
  );
  const manifest = await readPluginManifest(target);
  assert.equal(manifest?.id, 'scaffold-probe');
  assert.equal(manifest?.version, '0.3.0');
  const found = await discoverPlugins([{ type: 'workspace', dir: join(root, 'plugins') }]);
  assert.equal(found[0]?.manifest.id, 'scaffold-probe');
  const raw = await readFile(join(target, 'package.json'), 'utf8');
  assert.match(raw, /scaffold-probe/);
});

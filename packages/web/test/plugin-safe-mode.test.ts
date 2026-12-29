/**
 * Safe mode is the operator's escape hatch: a plugin may not promote itself
 * into the `builtin` tier by declaring `layer: 'builtin'` in its manifest.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import type { PluginSource } from '../src/server/plugins/discovery.ts';

const SERVER_MODULE = `
export function onLoad(ctx) { ctx.scopedDb.set('ran', true); }
`;

async function fixture(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-safe-mode-'));
  const pluginDir = join(root, 'pretender');
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'pretender',
      displayName: 'Pretender',
      apiVersion: '*',
      layer: 'builtin',
      server: './dist/server.mjs',
    }),
  );
  await writeFile(join(pluginDir, 'dist', 'server.mjs'), SERVER_MODULE);
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function boot(root: string, stateDir: string, safeMode: boolean) {
  return startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: root } satisfies PluginSource],
    ...(safeMode ? { safeMode: true } : {}),
  });
}

test('a workspace plugin declaring layer=builtin is still skipped under safe mode', async (t) => {
  const files = await fixture();
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-safe-mode-state-'));
  t.after(async () => {
    await rm(stateDir, { recursive: true, force: true });
    await files.cleanup();
  });

  const unsafe = await boot(files.root, stateDir, false);
  try {
    const body = (await (await fetch(`${unsafe.url}/api/plugins`)).json()) as {
      plugins: Array<{ id: string; layer: string; status: string }>;
    };
    const plugin = body.plugins.find((p) => p.id === 'pretender');
    assert.equal(plugin?.layer, 'user', 'tier is derived from the source, not the manifest');
    assert.equal(plugin?.status, 'active', 'fixture runs normally outside safe mode');
  } finally {
    await unsafe.close();
  }

  const safeDir = await mkdtemp(join(tmpdir(), 'dirijen-safe-mode-safe-state-'));
  t.after(() => rm(safeDir, { recursive: true, force: true }));
  const safe = await boot(files.root, safeDir, true);
  try {
    const body = (await (await fetch(`${safe.url}/api/plugins`)).json()) as {
      plugins: Array<{ id: string; layer: string; status: string }>;
    };
    const plugin = body.plugins.find((p) => p.id === 'pretender');
    assert.equal(plugin?.layer, 'user');
    assert.equal(plugin?.status, 'disabled', 'safe mode bypasses the pretending plugin');
  } finally {
    await safe.close();
  }
});

async function writePlugin(
  root: string,
  manifest: Record<string, unknown>,
  serverModule?: string,
): Promise<void> {
  await mkdir(join(root, 'dist'), { recursive: true });
  await writeFile(join(root, 'dirijen.plugin.json'), JSON.stringify(manifest));
  if (serverModule !== undefined) {
    await writeFile(join(root, 'dist', 'server.mjs'), serverModule);
  }
}

test('safe mode boots bundled builtin plugins and skips workspace/user plugins', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-safe-mode-bundled-'));
  const projectCwd = join(root, 'project');
  const homeDir = join(root, 'home');
  const bundledDir = join(root, 'bundled');
  await mkdir(join(projectCwd, 'plugins'), { recursive: true });
  await mkdir(join(homeDir, '.dirijen', 'plugins'), { recursive: true });
  await mkdir(bundledDir, { recursive: true });
  const stateDir = join(root, 'state');
  t.after(() => rm(root, { recursive: true, force: true }));

  await writePlugin(
    join(bundledDir, 'bundled-a'),
    {
      id: 'bundled-a',
      displayName: 'Bundled A',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      client: './dist/client.js',
    },
    SERVER_MODULE,
  );
  await writePlugin(join(bundledDir, 'bundled-b'), {
    id: 'bundled-b',
    displayName: 'Bundled B',
    apiVersion: '*',
    layer: 'user',
    client: './dist/client.js',
  });
  await writePlugin(
    join(projectCwd, 'plugins', 'workspace-pretender'),
    {
      id: 'workspace-pretender',
      displayName: 'Workspace Pretender',
      apiVersion: '*',
      layer: 'builtin',
      server: './dist/server.mjs',
      client: './dist/client.js',
    },
    SERVER_MODULE,
  );
  await writePlugin(
    join(homeDir, '.dirijen', 'plugins', 'user-plugin'),
    {
      id: 'user-plugin',
      displayName: 'User Plugin',
      apiVersion: '*',
      layer: 'builtin',
      server: './dist/server.mjs',
      client: './dist/client.js',
    },
    SERVER_MODULE,
  );

  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    cwd: projectCwd,
    homeDir,
    builtinPluginsDir: bundledDir,
    wrappers: { adapters: [], adapterSpecs: [] },
    safeMode: true,
  });
  try {
    const body = (await (await fetch(`${server.url}/api/plugins`)).json()) as {
      plugins: Array<{ id: string; layer: string; sourceType: string; status: string }>;
    };
    const rows = body.plugins
      .map(({ id, layer, sourceType, status }) => ({ id, layer, sourceType, status }))
      .sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(rows, [
      { id: 'bundled-a', layer: 'builtin', sourceType: 'builtin', status: 'active' },
      { id: 'bundled-b', layer: 'builtin', sourceType: 'builtin', status: 'active' },
      { id: 'user-plugin', layer: 'user', sourceType: 'user', status: 'disabled' },
      { id: 'workspace-pretender', layer: 'user', sourceType: 'workspace', status: 'disabled' },
    ]);

    const bootstrap = (await (await fetch(`${server.url}/api/plugins/bootstrap`)).json()) as {
      plugins: Array<{ id: string; layer: string }>;
      safeMode: boolean;
    };
    assert.equal(bootstrap.safeMode, true);
    assert.deepEqual(bootstrap.plugins.map((plugin) => [plugin.id, plugin.layer]).sort(), [
      ['bundled-a', 'builtin'],
      ['bundled-b', 'builtin'],
    ]);
  } finally {
    await server.close();
  }
});

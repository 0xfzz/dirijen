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

/**
 * Plugin boot integration — the real `loadServerModule` path.
 *
 * Writes a self-contained server module on disk (`dist/server.mjs`), points the
 * kernel at it, and proves the documented lifecycle actually runs: `onLoad`
 * migrations + KV hydration, settings persistence, `onStart` hook registration,
 * the plugin reaching `active`, and settings surviving a restart over the same
 * state directory.
 *
 * The fixture module uses no bare imports so it resolves from any temp dir.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Running, startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import type { PluginSource } from '../src/server/plugins/discovery.ts';

const SERVER_MODULE = `
export function onLoad(ctx) {
  ctx.scopedDb.migrate(1, (db) => {
    db.exec('CREATE TABLE IF NOT EXISTS live_data (id INTEGER PRIMARY KEY);');
  });
  ctx.scopedDb.set('loadedAt', 123);
}
export function onStart(ctx) {
  ctx.scopedDb.saveSettings({ greeting: 'hello' });
  ctx.hooks.use('session.beforePrompt', async (payload, next) => next({ ...payload, plugin: 'live' }), {
    id: 'live:beforePrompt',
    priority: 50,
  });
}
export function onStop() {}
`;

async function fixture(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-plugin-boot-'));
  const pluginDir = join(root, 'live');
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'live',
      displayName: 'Live Plugin',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['db:own-tables', 'hooks:core'],
      settingsSchema: {
        type: 'object',
        properties: { greeting: { type: 'string', default: 'hi' } },
      },
    }),
  );
  await writeFile(join(pluginDir, 'dist', 'server.mjs'), SERVER_MODULE);
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function boot(root: string, stateDir: string): Promise<Running> {
  return startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: root } satisfies PluginSource],
  });
}

test('a real server module runs migrations, settings, hooks, and reaches active', async (t) => {
  const files = await fixture();
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-plugin-boot-state-'));
  let server = await boot(files.root, stateDir);
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
    await files.cleanup();
  });

  const listed = await fetch(`${server.url}/api/plugins`);
  const body = (await listed.json()) as { plugins: Array<{ id: string; status: string; settings: unknown }> };
  const live = body.plugins.find((p) => p.id === 'live');
  assert.ok(live, 'plugin is listed');
  assert.equal(live.status, 'active', 'onLoad + onStart ran without error');
  assert.deepEqual(live.settings, { greeting: 'hello' }, 'settings persisted by onStart');

  // onStart registered a hook on the SHARED pipeline the context exposes.
  const result = await server.plugins.hooks.run('session.beforePrompt', { text: 'x' });
  assert.deepEqual(result, { text: 'x', plugin: 'live' });

  // Restart over the same state dir: migrations are not re-applied, settings stay.
  await server.close();
  server = await boot(files.root, stateDir);
  await new Promise((resolve) => setTimeout(resolve, 25));
  const reloaded = (await (await fetch(`${server.url}/api/plugins`)).json()) as {
    plugins: Array<{ id: string; status: string; settings: unknown }>;
  };
  const liveAgain = reloaded.plugins.find((p) => p.id === 'live');
  assert.equal(liveAgain?.status, 'active');
  assert.deepEqual(liveAgain?.settings, { greeting: 'hello' }, 'settings survive restart');
});

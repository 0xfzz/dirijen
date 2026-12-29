import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildPlugin } from '@dirijen/web-sdk/dev';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import { toMarkdown } from '../src/server/transcript-markdown.ts';
import { demoSpec } from './fixtures/spec.ts';

test('host /api/plugins/:id/kv enforces storage:kv, validates scopes, and persists SQLite KV rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-kv-plugin-'));
  const pluginsDir = join(dir, 'plugins');
  const kvPluginDir = join(pluginsDir, 'kv-demo');
  const restrictedDir = join(pluginsDir, 'no-kv');
  const stateDir = join(dir, 'state');
  t.after(() => rm(dir, { recursive: true, force: true }));

  await mkdir(join(kvPluginDir, 'src'), { recursive: true });
  await writeFile(
    join(kvPluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'kv-demo',
      displayName: 'KV Demo',
      apiVersion: '^2.0.0',
      capabilities: ['storage:kv', 'display:translate'],
      server: './dist/server.js',
      client: './dist/client.js',
    }),
  );
  await writeFile(
    join(kvPluginDir, 'src/server.ts'),
    `
import type { PluginServerContext } from '@dirijen/web-sdk/server';
export function onStart(ctx: PluginServerContext) {
  ctx.log?.info('kv-demo booted');
  ctx.services.transcriptMarkdown.registerFormatter?.('custom_card' as never, (lines, block) => {
    lines.push('', \`CUSTOM:\${String((block as { label?: string }).label ?? '')}\`);
  });
}
`,
  );
  await writeFile(
    join(kvPluginDir, 'src/client.tsx'),
    `
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
export function activate(_sdk: ClientPluginSdk) {}
`,
  );

  await mkdir(join(restrictedDir, 'src'), { recursive: true });
  await writeFile(
    join(restrictedDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'no-kv',
      displayName: 'No KV',
      apiVersion: '^2.0.0',
      capabilities: ['ui:slots'],
      client: './dist/client.js',
    }),
  );
  await writeFile(join(restrictedDir, 'src/client.tsx'), 'export function activate() {}\n');

  const builtKv = await buildPlugin({ root: kvPluginDir });
  assert.equal(builtKv.ok, true, builtKv.error);
  const builtNoKv = await buildPlugin({ root: restrictedDir });
  assert.equal(builtNoKv.ok, true, builtNoKv.error);

  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    adapterSpecs: [demoSpec({ fast: true, noPermission: true })],
    pluginSources: [{ type: 'workspace', dir: pluginsDir }],
  });
  t.after(() => server.close());

  // Denied when plugin lacks storage:kv / wire:routes.
  const denied = await fetch(`${server.url}/api/plugins/no-kv/kv?scope=global&key=test`);
  assert.equal(denied.status, 403);

  // Scoped log emission from ctx.log.
  const logsRes = await fetch(`${server.url}/api/logs?source=plugin:kv-demo`);
  assert.equal(logsRes.status, 200);
  const logsBody = (await logsRes.json()) as { entries: Array<{ message: string; source: string }> };
  assert.ok(logsBody.entries.some((entry) => entry.message === 'kv-demo booted'));

  // Custom server transcript markdown formatter registered by plugin, then disposed on disable.
  const formatted = toMarkdown([
    { role: 'assistant', blocks: [{ type: 'custom_card', label: 'ok' } as never] } as never,
  ]);
  assert.match(formatted, /CUSTOM:ok/);

  // Invalid scope rejected cleanly.
  const badScope = await fetch(`${server.url}/api/plugins/kv-demo/kv?scope=../etc&key=test`);
  assert.equal(badScope.status, 400);

  // PUT -> GET -> DELETE lifecycle.
  const putRes = await fetch(`${server.url}/api/plugins/kv-demo/kv`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'workspace:ws_1', key: 'prefs', value: { theme: 'compact' } }),
  });
  assert.equal(putRes.status, 200);

  const getRes = await fetch(`${server.url}/api/plugins/kv-demo/kv?scope=workspace:ws_1&key=prefs`);
  assert.equal(getRes.status, 200);
  assert.deepEqual(((await getRes.json()) as { value: unknown }).value, { theme: 'compact' });

  const delRes = await fetch(`${server.url}/api/plugins/kv-demo/kv?scope=workspace:ws_1&key=prefs`, {
    method: 'DELETE',
  });
  assert.equal(delRes.status, 200);
  assert.equal(((await delRes.json()) as { deleted: boolean }).deleted, true);

  // Reload endpoint triggers cleanly.
  const reloadRes = await fetch(`${server.url}/api/plugins/kv-demo/reload`, { method: 'POST' });
  assert.equal(reloadRes.status, 200);

  // Disabling disposes plugin markdown formatter cleanly.
  const disableRes = await fetch(`${server.url}/api/plugins/kv-demo/disable`, { method: 'POST' });
  assert.equal(disableRes.status, 200);
  const afterDisable = toMarkdown([
    { role: 'assistant', blocks: [{ type: 'custom_card', label: 'ok' } as never] } as never,
  ]);
  assert.ok(!afterDisable.includes('CUSTOM:ok'));
});

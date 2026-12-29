/**
 * `/api/plugins/*` integration — the asset route is the security-critical one.
 *
 * Boots a REAL server with a REAL fixture plugin on disk and proves:
 *   - the control plane is reachable and reports the plugin,
 *   - a legitimate `dist/` asset is served,
 *   - traversal (`..`, encoded, backslash, absolute) never escapes `dist/` and
 *     never returns the out-of-root secret's bytes,
 *   - the control plane is behind the wire's auth middleware.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Running, startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import type { PluginSource } from '../src/server/plugins/discovery.ts';

const OUTSIDE_SECRET = 'OUTSIDE-DIST-SECRET-DO-NOT-SERVE';
const ASSET_BODY = 'export const ok = true;\n';

async function fixturePluginsRoot(): Promise<{
  root: string;
  pluginDir: string;
  cleanup: () => Promise<void>;
}> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-plugins-'));
  const pluginDir = join(root, 'evil');
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'evil',
      displayName: 'Evil Fixture',
      apiVersion: '*',
      layer: 'user',
      client: './dist/client.js',
      styles: './dist/styles.css',
    }),
  );
  await writeFile(join(pluginDir, 'dist', 'client.js'), ASSET_BODY);
  await writeFile(join(pluginDir, 'dist', 'styles.css'), 'body{}\n');
  // Deliberately outside `dist/`: a traversal that worked would leak this.
  await writeFile(join(pluginDir, 'outside.txt'), OUTSIDE_SECRET);
  return { root, pluginDir, cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function bootWithSources(sources: readonly PluginSource[], extra: Record<string, unknown> = {}) {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-plugins-state-'));
  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: sources,
    ...extra,
  });
  return {
    server,
    stateDir,
    async dispose() {
      await server.close();
      await rm(stateDir, { recursive: true, force: true });
    },
  };
}

test('lists plugins, serves a dist asset, and rejects every traversal shape', async (t) => {
  const fixture = await fixturePluginsRoot();
  const booted = await bootWithSources([{ type: 'workspace', dir: fixture.root }]);
  t.after(async () => {
    await booted.dispose();
    await fixture.cleanup();
  });
  const { server } = booted;

  const list = await fetch(`${server.url}/api/plugins`);
  assert.equal(list.status, 200);
  const body = (await list.json()) as { plugins: Array<{ id: string; status: string }> };
  const plugin = body.plugins.find((p) => p.id === 'evil');
  assert.ok(plugin, 'discovered plugin is listed');
  assert.equal(plugin.status, 'active', 'a plugin without a server entry still activates');

  const bootstrap = await fetch(`${server.url}/api/plugins/bootstrap`);
  assert.equal(bootstrap.status, 200);
  const boot = (await bootstrap.json()) as { plugins: Array<{ id: string; clientUrl?: string }> };
  assert.equal(boot.plugins.find((p) => p.id === 'evil')?.clientUrl, '/api/plugins/evil/assets/client.js');

  // Legitimate asset.
  const asset = await fetch(`${server.url}/api/plugins/evil/assets/client.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') ?? '', /javascript/);
  assert.equal(await asset.text(), ASSET_BODY);

  const traversals = [
    '..%2Foutside.txt',
    '%2e%2e%2Foutside.txt',
    '....%2F%2Foutside.txt',
    '..%5Coutside.txt',
    '%2e%2e%5coutside.txt',
    '..%2F..%2F..%2Fetc%2Fpasswd',
    'subdir%2F..%2F..%2Foutside.txt',
  ];
  for (const attempt of traversals) {
    const res = await fetch(`${server.url}/api/plugins/evil/assets/${attempt}`);
    const text = await res.text();
    assert.ok(
      res.status === 400 || res.status === 404,
      `traversal '${attempt}' must be refused, got ${res.status}`,
    );
    assert.ok(!text.includes(OUTSIDE_SECRET), `traversal '${attempt}' leaked the out-of-root file`);
    assert.ok(!text.includes('root:'), `traversal '${attempt}' leaked /etc/passwd`);
  }

  // Unknown plugin never reveals a filesystem path.
  const unknown = await fetch(`${server.url}/api/plugins/ghost/assets/client.js`);
  assert.equal(unknown.status, 404);
});

test('the plugin control plane is behind the auth middleware', async (t) => {
  const fixture = await fixturePluginsRoot();
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-plugins-auth-'));
  const server: Running = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    password: 'sekret',
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: fixture.root }],
  });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
    await fixture.cleanup();
  });

  const unauthenticated = await fetch(`${server.url}/api/plugins`);
  assert.equal(unauthenticated.status, 401, 'unauthenticated control-plane read is refused');

  const login = await fetch(`${server.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'sekret', tokenDelivery: 'json' }),
  });
  assert.equal(login.status, 200);
  const issued = (await login.json()) as { accessToken: string };

  const listed = await fetch(`${server.url}/api/plugins`, {
    headers: { authorization: `Bearer ${issued.accessToken}` },
  });
  assert.equal(listed.status, 200);
  const body = (await listed.json()) as { plugins: Array<{ id: string }> };
  assert.ok(body.plugins.some((p) => p.id === 'evil'));
});

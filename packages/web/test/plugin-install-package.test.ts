/**
 * Install a plugin from a package spec (plan T-10, gap G-06): the package is resolved from the host's own
 * installed packages (nothing is downloaded, no install script runs), copied into the host-controlled
 * `user` folder, and lands in the `user` trust layer whatever its manifest claims.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startServer } from '../server.ts';

async function withHost(body: (ctx: { url: string; root: string }) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-install-pkg-'));
  const pkg = join(root, 'node_modules', 'probe-pkg-plugin');
  await mkdir(join(pkg, 'dist'), { recursive: true });
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({ name: 'probe-pkg-plugin', version: '1.2.3', main: './dist/server.mjs' }),
  );
  await writeFile(
    join(pkg, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'probe-pkg',
      displayName: 'Probe: from a package',
      apiVersion: '*',
      version: '1.2.3',
      layer: 'builtin', // a manifest may claim anything; the install source decides
      server: './dist/server.mjs',
      capabilities: ['storage:kv', 'hooks:core'],
    }),
  );
  await writeFile(join(pkg, 'dist', 'server.mjs'), 'export default { onStart() {} };\n');
  const server = await startServer({
    port: 0,
    stateDir: join(root, 'state'),
    cwd: root,
    homeDir: join(root, 'home'),
    noAuth: true,
    quiet: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [{ type: 'user', dir: join(root, 'user-plugins') }],
  });
  try {
    await body({ url: server.url, root });
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}

const install = (url: string, body: unknown) =>
  fetch(`${url}/api/plugins/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

test('a package spec previews, installs into the user folder, and lands in the user layer', async () => {
  await withHost(async ({ url }) => {
    const preview = await install(url, { package: 'probe-pkg-plugin', preview: true });
    assert.equal(preview.status, 200);
    assert.equal(((await preview.json()) as { plugin: { id: string } }).plugin.id, 'probe-pkg');

    const done = await install(url, { package: 'probe-pkg-plugin' });
    assert.equal(done.status, 201, await done.text());

    const list = (await (await fetch(`${url}/api/plugins`)).json()) as {
      plugins: Array<{ id: string; layer: string; grantedCaps?: string[] }>;
    };
    const plugin = list.plugins.find((entry) => entry.id === 'probe-pkg');
    assert.ok(plugin, 'the plugin is registered');
    assert.equal(plugin.layer, 'user', 'a manifest claiming builtin does not get the builtin layer');
    assert.ok(Array.isArray(plugin.grantedCaps), 'the list reports granted capabilities');
    assert.ok(plugin.grantedCaps.includes('storage:kv'), 'a plain capability is granted');
    assert.ok(!plugin.grantedCaps.includes('hooks:core'), 'privileged capability is withheld');
  });
});

test('a bare name in the existing path field is read as a package when no such folder exists', async () => {
  await withHost(async ({ url }) => {
    const reply = await install(url, { path: 'probe-pkg-plugin', preview: true });
    const body = (await reply.json()) as { plugin?: { id: string } };
    assert.equal(reply.status, 200, JSON.stringify(body));
    assert.equal(body.plugin?.id, 'probe-pkg');
  });
});

test('an uninstalled package is refused, and so is giving both a path and a package', async () => {
  await withHost(async ({ url, root }) => {
    const missing = await install(url, { package: 'no-such-package-here' });
    assert.equal(missing.status, 400);
    assert.match(await missing.text(), /not installed on this host/);

    const both = await install(url, { package: 'probe-pkg-plugin', path: root });
    assert.equal(both.status, 400);
    assert.match(await both.text(), /exactly one of path or package/);

    const neither = await install(url, {});
    assert.equal(neither.status, 400);
  });
});

test('a second install of the same package needs overwrite', async () => {
  await withHost(async ({ url }) => {
    assert.equal((await install(url, { package: 'probe-pkg-plugin' })).status, 201);
    assert.equal((await install(url, { package: 'probe-pkg-plugin' })).status, 409);
    assert.equal((await install(url, { package: 'probe-pkg-plugin', overwrite: true })).status, 201);
  });
});

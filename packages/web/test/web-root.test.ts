import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { resolveCliStartOptions, startServer } from '../server.ts';
import { demoSpec } from './fixtures/spec.ts';

test('--web-root resolves against cwd and no environment variable can set it', () => {
  const env = { DIRIJEN_WEB_ROOT: '/workspace/elsewhere' };
  assert.equal(resolveCliStartOptions([], env, '/workspace').webRoot, undefined);
  assert.equal(
    resolveCliStartOptions(['--web-root', 'built'], env, '/workspace').webRoot,
    resolve('/workspace', 'built'),
  );
});

test('the server serves the client from webRoot', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-web-root-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'index.html'), '<div id="root">from web-root</div>');

  const server = await startServer({
    port: 0,
    cwd: root,
    homeDir: root,
    stateDir: join(root, 'state'),
    webRoot: root,
    noAuth: true,
    quiet: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    adapterSpecs: [demoSpec({ fast: true, noPermission: true })],
    pluginSources: [],
  });
  t.after(() => server.close());

  const response = await fetch(server.url);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /from web-root/);
});

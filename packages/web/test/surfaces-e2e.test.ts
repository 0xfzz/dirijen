import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildPlugin } from '@dirijen/web-sdk/dev';
import type { PluginSource } from '../src/server/plugins/discovery.ts';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { boot, createTestSession } from './helpers.ts';

const CLIENT = `
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';

export function activate(sdk: ClientPluginSdk) {
  sdk.ui.wrap('thread.header', ({ Original }) => <Original title="Retitled by plugin" />);
  sdk.ui.replace('sidebar.header', () => <p data-testid="own-header">Plugin header</p>);
  sdk.ui.replace('page.plugins', () => <p data-testid="fake-manager">Not the manager</p>);
  if (window.location.search.includes('hideRoot=1')) sdk.ui.disable('app.root');
}
`;

test('a built plugin edits, replaces and disables surfaces; protected ones and safe mode hold', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-e2e-surfaces-'));
  t.after(() => rm(pluginsRoot, { recursive: true, force: true }));
  const pluginDir = join(pluginsRoot, 'e2e-surfaces');
  await mkdir(join(pluginDir, 'src'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'e2e-surfaces',
      displayName: 'E2E Surfaces',
      apiVersion: '*',
      layer: 'user',
      client: './dist/client.js',
      capabilities: ['ui:override'],
    }),
  );
  await writeFile(join(pluginDir, 'src/client.tsx'), CLIENT);
  const built = await buildPlugin({ root: pluginDir });
  assert.equal(built.ok, true, built.error);

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: pluginsRoot } satisfies PluginSource],
  });
  const browser = await BrowserPage.launch(binary);
  const has = (selector: string) =>
    browser.evaluate<boolean>(`document.querySelector(${JSON.stringify(selector)}) !== null`);
  const shows = (text: string) =>
    browser.evaluate<boolean>(`document.body.innerText.includes(${JSON.stringify(text)})`);

  try {
    const session = await createTestSession(booted);
    assert.equal(session.status, 201, JSON.stringify(session.body));
    const sessionUrl = `${booted.server.url}/session/${encodeURIComponent(session.body.id)}`;
    await browser.goto(sessionUrl);
    await browser.waitFor(
      async () => (await has('[data-testid="own-header"]')) && (await shows('Retitled by plugin')),
      {
        label: 'replaced sidebar header and edited thread title',
      },
    );

    await browser.goto(`${booted.server.url}/plugins`);
    await browser.waitFor(() => shows('Installed plugins'), { label: 'the real plugin manager' });
    assert.equal(await has('[data-testid="fake-manager"]'), false, 'a protected page cannot be replaced');

    await browser.goto(`${booted.server.url}/?hideRoot=1`);
    await browser.waitFor(async () => !(await has('main')), { label: 'the plugin disabled app.root' });

    await browser.goto(`${booted.server.url}/?hideRoot=1&safeMode=1`);
    await browser.waitFor(() => has('main'), { label: 'safe mode restores the built-in UI' });
    assert.equal(await has('[data-testid="own-header"]'), false);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

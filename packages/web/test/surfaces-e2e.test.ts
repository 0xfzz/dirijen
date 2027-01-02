import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildPlugin } from '@dirijen/web-sdk/dev';
import type { PluginSource } from '../src/server/plugins/discovery.ts';
import { BrowserPage, requireChromium } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession } from './helpers.ts';

const CLIENT = `
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';

export function activate(sdk: ClientPluginSdk) {
  sdk.ui.wrap('thread.header', ({ Original }) => <Original title="Retitled by plugin" />);
  sdk.ui.replace('sidebar.header', () => <p data-testid="own-header">Plugin header</p>);
  sdk.ui.replace('page.plugins', () => <p data-testid="fake-manager">Not the manager</p>);
  sdk.ui.replace('thread.cwdBar', ({ cwd }) => <p data-testid="own-cwd">{String(cwd)}</p>);
  sdk.ui.replace('composer.modelChip', ({ session }) => (
    <p data-testid="own-model">{String((session as { id: string }).id)}</p>
  ));
  sdk.ui.replace('composer.effort', () => <p data-testid="own-effort">Plugin thinking level</p>);
  if (window.location.search.includes('hideRoot=1')) sdk.ui.disable('app.root');
}
`;

test('a built plugin edits, replaces and disables surfaces; protected ones and safe mode hold', async (t) => {
  const binary = requireChromium(t);
  if (binary === null) return;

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

  // Declared levels, so the composer offers a Thinking tab.
  const base = demoSpec({ fast: true, noPermission: true });
  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: {
      ...base,
      effortLevels: [{ id: 'low', name: 'Low' }],
      launch: { ...base.launch, effort: { flag: '--effort' } },
    },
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

    await browser.waitFor(() => has('[data-testid="own-cwd"]'), { label: 'replaced thread.cwdBar' });
    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.waitFor(() => has('[data-testid="own-model"]'), { label: 'replaced composer.modelChip' });
    await browser.clickButtonByText('Thinking', { rootSelector: '[data-ui="composer-model-panel"]' });
    await browser.waitFor(() => has('[data-testid="own-effort"]'), { label: 'replaced composer.effort' });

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

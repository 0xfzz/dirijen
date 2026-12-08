import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPlugin, lintPluginUi } from '@dirijen/web-sdk/dev';
import {
  DEFAULT_QUICK_PROMPTS,
  filterQuickPromptsForWorkspace,
  normalizeQuickPrompts,
} from '../src/shared.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(PLUGIN_ROOT, '../..');

test('quick-prompt normalization, filtering, and UI lint', () => {
  const normalized = normalizeQuickPrompts([
    { id: 'dup', label: ' Continue ', prompt: ' Continue next step ', action: 'send' },
    { id: 'dup', label: 'Test', prompt: 'Run tests', action: 'invalid', workspaceId: 'ws_1' },
    { id: 'empty', label: '   ', prompt: 'Ignored' },
    { id: 'empty2', label: 'Ignored', prompt: '   ' },
  ]);

  assert.equal(normalized.length, 2);
  assert.deepEqual(normalized[0], {
    id: 'dup',
    label: 'Continue',
    prompt: 'Continue next step',
    action: 'send',
  });
  assert.deepEqual(normalized[1], {
    id: 'dup-2',
    label: 'Test',
    prompt: 'Run tests',
    action: 'insert',
    workspaceId: 'ws_1',
  });

  assert.deepEqual(
    filterQuickPromptsForWorkspace(normalized, undefined).map((p) => p.id),
    ['dup'],
  );
  assert.deepEqual(
    filterQuickPromptsForWorkspace(normalized, 'ws_1').map((p) => p.id),
    ['dup', 'dup-2'],
  );
  assert.deepEqual(
    filterQuickPromptsForWorkspace(normalized, 'ws_2').map((p) => p.id),
    ['dup'],
  );

  const lint = lintPluginUi({ root: PLUGIN_ROOT });
  assert.equal(lint.ok, true, JSON.stringify(lint.violations));
});

test('quick-prompt server routes persist, validate, and reset prompts', async (t) => {
  const buildResult = await buildPlugin({ root: PLUGIN_ROOT });
  assert.equal(buildResult.ok, true, buildResult.error);

  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-quick-prompt-'));
  t.after(async () => {
    await rm(stateDir, { recursive: true, force: true });
  });

  const { startServer } = await import(resolve(REPO_ROOT, 'packages/web/server.ts'));
  const { demoSpec } = await import(resolve(REPO_ROOT, 'packages/web/test/fixtures/spec.ts'));

  const server = await startServer({
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    adapterSpecs: [demoSpec({ fast: true, noPermission: true })],
    pluginSources: [{ type: 'workspace', dir: join(REPO_ROOT, 'plugins') }],
  });
  t.after(async () => {
    await server.close();
  });

  const initialRes = await fetch(`${server.url}/api/plugins/quick-prompt/prompts`);
  assert.equal(initialRes.status, 200);
  const initialBody = (await initialRes.json()) as {
    items: typeof DEFAULT_QUICK_PROMPTS;
    customized: boolean;
  };
  assert.equal(initialBody.customized, false);
  assert.equal(initialBody.items.length, DEFAULT_QUICK_PROMPTS.length);

  const badRes = await fetch(`${server.url}/api/plugins/quick-prompt/prompts`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nope: true }),
  });
  assert.equal(badRes.status, 400);

  const customItems = [
    { id: 'custom-1', label: 'Fix lint', prompt: 'Fix all biome lint warnings.', action: 'send' },
    { id: 'custom-2', label: 'Explain', prompt: 'Explain this diff.', action: 'insert', workspaceId: 'ws_a' },
  ];
  const putRes = await fetch(`${server.url}/api/plugins/quick-prompt/prompts`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items: customItems }),
  });
  assert.equal(putRes.status, 200);

  const savedRes = await fetch(`${server.url}/api/plugins/quick-prompt/prompts`);
  const savedBody = (await savedRes.json()) as {
    items: typeof customItems;
    customized: boolean;
  };
  assert.equal(savedBody.customized, true);
  assert.deepEqual(savedBody.items, customItems);

  const resetRes = await fetch(`${server.url}/api/plugins/quick-prompt/prompts/reset`, {
    method: 'POST',
  });
  assert.equal(resetRes.status, 200);
  const resetBody = (await resetRes.json()) as {
    items: typeof DEFAULT_QUICK_PROMPTS;
    customized: boolean;
  };
  assert.equal(resetBody.customized, false);
  assert.equal(resetBody.items.length, DEFAULT_QUICK_PROMPTS.length);
});

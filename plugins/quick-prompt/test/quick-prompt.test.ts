import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPlugin, lintPluginUi } from '@dirijen/web-sdk/dev';
import {
  DEFAULT_QUICK_PROMPTS,
  filterQuickPromptsForWorkspace,
  normalizeQuickPrompts,
  readComposerSlotContext,
  resolveStoredQuickPrompts,
} from '../src/shared.ts';
import { QuickPromptManagerChannel } from '../src/quick-prompt-channel.ts';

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

  // Legacy `{ items }` objects (migrated from pre-KV server.ts) and corrupted values degrade safely.
  assert.deepEqual(
    resolveStoredQuickPrompts({ items: [{ id: 'legacy', label: 'Legacy', prompt: 'From DB' }] }),
    [{ id: 'legacy', label: 'Legacy', prompt: 'From DB', action: 'insert' }],
  );
  assert.deepEqual(resolveStoredQuickPrompts({ items: [] }), []);
  assert.equal(resolveStoredQuickPrompts(null), undefined);
  assert.equal(resolveStoredQuickPrompts({ corrupted: true }), undefined);
  assert.deepEqual(filterQuickPromptsForWorkspace([], 'ws_1'), []);
  assert.deepEqual(
    readComposerSlotContext({ sessionId: 'ses_1', session: { id: 'ses_1', workspaceId: 'ws_1' }, busy: true }),
    { sessionId: 'ses_1', session: { id: 'ses_1', workspaceId: 'ws_1' }, busy: true },
  );
  assert.deepEqual(readComposerSlotContext({ sessionId: 7, surface: 'onboarding' }), {
    surface: 'onboarding',
  });
  assert.deepEqual(readComposerSlotContext(undefined), {});

  const manifest = JSON.parse(
    readFileSync(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8'),
  ) as { settingsSchema?: unknown };
  assert.equal(manifest.settingsSchema, undefined, 'quick-prompt has no manifest settings schema');

  const lint = lintPluginUi({ root: PLUGIN_ROOT });
  assert.equal(lint.ok, true, JSON.stringify(lint.violations));
});

test('quick-prompt manager channels are isolated per activation and dispose listeners', () => {
  const first = new QuickPromptManagerChannel();
  const second = new QuickPromptManagerChannel();
  const firstSeen: Array<string | undefined> = [];
  const secondSeen: Array<string | undefined> = [];
  const disposeFirst = first.subscribe((sessionId) => firstSeen.push(sessionId));
  second.subscribe((sessionId) => secondSeen.push(sessionId));

  first.open('session-a');
  second.open('session-b');
  assert.deepEqual(firstSeen, ['session-a']);
  assert.deepEqual(secondSeen, ['session-b']);

  disposeFirst();
  first.open('after-unsubscribe');
  assert.deepEqual(firstSeen, ['session-a']);

  second.clear();
  second.open('after-clear');
  assert.deepEqual(secondSeen, ['session-b']);
});

test('quick-prompt builds standalone Tailwind CSS and persists via generic /api/plugins/:id/kv', async (t) => {
  const buildResult = await buildPlugin({ root: PLUGIN_ROOT });
  assert.equal(buildResult.ok, true, buildResult.error);
  assert.deepEqual(buildResult.files, ['client.js', 'styles.css']);

  const css = await readFile(join(PLUGIN_ROOT, 'dist/styles.css'), 'utf8');
  assert.match(css, /^@layer dirijen-plugins \{/);
  assert.ok(css.includes('.quick-prompt-strip') && css.includes('overflow-x'), 'standalone Tailwind utilities included');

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

  const initialRes = await fetch(`${server.url}/api/plugins/quick-prompt/kv?scope=global&key=prompts`);
  assert.equal(initialRes.status, 200);
  const initialBody = (await initialRes.json()) as { scope: string; key: string; value?: unknown };
  assert.equal(initialBody.value, undefined);

  const customItems = [
    { id: 'custom-1', label: 'Fix lint', prompt: 'Fix all biome lint warnings.', action: 'send' },
    { id: 'custom-2', label: 'Explain', prompt: 'Explain this diff.', action: 'insert', workspaceId: 'ws_a' },
  ];
  const putRes = await fetch(`${server.url}/api/plugins/quick-prompt/kv`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'global', key: 'prompts', value: customItems }),
  });
  assert.equal(putRes.status, 200);

  const savedRes = await fetch(`${server.url}/api/plugins/quick-prompt/kv?scope=global&key=prompts`);
  const savedBody = (await savedRes.json()) as { value?: typeof customItems };
  assert.deepEqual(savedBody.value, customItems);

  const resetRes = await fetch(`${server.url}/api/plugins/quick-prompt/kv?scope=global&key=prompts`, {
    method: 'DELETE',
  });
  assert.equal(resetRes.status, 200);
  const resetBody = (await resetRes.json()) as { deleted: boolean };
  assert.equal(resetBody.deleted, true);
  assert.equal(DEFAULT_QUICK_PROMPTS.length > 0, true);
});

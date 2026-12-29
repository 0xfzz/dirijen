/**
 * Pluggable BYO harnesses — the control plane, end to end, over real HTTP.
 *
 * The claim under test is the plan's core one: a harness that no host code knows
 * about can be DISCOVERED, INSTALLED, CONFIGURED, USED, DISABLED, RELOADED and
 * UNINSTALLED at runtime, with no server restart and no `@dirijen/adapter-*`
 * import anywhere in the host. Every harness here is a plain module the test
 * writes into a temp directory.
 */

import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import { Cause, Effect, Exit, Option } from 'effect';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import { discoverHarnesses } from '../src/server/harnesses/discovery.ts';
import { loadHarnessEffect } from '../src/server/harnesses/loader.ts';

/**
 * A harness package as a BYO author would write it: a manifest, two icons, and
 * one module exporting `createAdapter(options)`.
 *
 * Deliberately a `.mjs` with no imports: it proves the loader resolves the
 * declared settings (`binary`, `extraArgs`) and the Dirijen port, not a build
 * pipeline or a workspace dependency.
 */
const harnessModule = (id: string) => `export function createAdapter(options = {}) {
  const binary = options.binary ?? 'byo-agent';
  const extra = options.extraArgs ?? [];
  return {
    contract: 2,
    id: '${id}',
    name: 'Bring Your Own Harness',
    description: 'A harness the host has never heard of.',
    tier: 'T1',
    capabilities: { streaming: true, resume: false, mcp: false, images: false },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    async probe() {
      return { installed: true, binary, version: '1.2.3', auth: { state: 'unknown' } };
    },
    async *run() {
      yield { type: 'text.delta', text: 'binary=' + binary + (extra.length ? ' args=' + extra.join(',') : '') };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  };
}

export default createAdapter();
`;

const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#123456"/></svg>\n';

const MANIFEST = {
  id: 'byo',
  displayName: 'Bring Your Own Harness',
  description: 'A harness the host has never heard of.',
  contractVersion: 2,
  entry: './harness.mjs',
  icons: { light: './assets/icon-light.svg', dark: './assets/icon-dark.svg' },
  settingsSchema: {
    type: 'object',
    properties: {
      binary: { type: 'string', title: 'Executable path' },
      extraArgs: { type: 'array', items: { type: 'string' }, title: 'Additional arguments' },
    },
  },
};

async function writeHarness(root: string, overrides: Partial<typeof MANIFEST> = {}): Promise<void> {
  await mkdir(join(root, 'assets'), { recursive: true });
  const manifest = { ...MANIFEST, ...overrides };
  await writeFile(join(root, 'dirijen.adapter.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(root, 'harness.mjs'), harnessModule(manifest.id));
  await writeFile(join(root, 'assets', 'icon-light.svg'), ICON);
  await writeFile(join(root, 'assets', 'icon-dark.svg'), ICON);
}

interface Booted {
  url: string;
  close(): Promise<void>;
}

async function bootHarnessServer(adaptersDir: string): Promise<Booted> {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-harness-state-'));
  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    noDefaultAdapters: true,
    pluginSources: [],
    harnessSources: [
      { type: 'workspace', dir: adaptersDir },
      // The user tier is where installs land; production always has one.
      { type: 'user', dir: join(adaptersDir, '..', 'user-adapters') },
    ],
  });
  return {
    url: server.url,
    async close() {
      await server.close();
      await rm(stateDir, { recursive: true, force: true });
    },
  };
}

type Messages = Array<{ role: string; blocks: Array<{ type: string; text?: string }> }>;

const textOf = (messages: Messages): string =>
  messages
    .filter((message) => message.role === 'assistant')
    .flatMap((message) => message.blocks)
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('');

async function json<T = unknown>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as T };
}

test('a BYO harness is discovered, decorated, configurable, usable, and removable at runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-byo-'));
  const adaptersDir = join(root, 'adapters');
  await writeHarness(join(adaptersDir, 'byo'));
  const server = await bootHarnessServer(adaptersDir);

  try {
    // 1. Discovered at boot with NO knowledge of it in host code.
    const catalog = await json<{ adapters: Array<Record<string, any>> }>(
      `${server.url}/api/adapters/catalog`,
    );
    assert.equal(catalog.status, 200);
    const entry = catalog.body.adapters.find((adapter) => adapter['id'] === 'byo');
    assert.ok(entry, 'the BYO harness is discovered from the workspace tier');
    assert.equal(entry['status'], 'active');
    assert.equal(entry['displayName'], 'Bring Your Own Harness');
    assert.equal(entry['contractVersion'], 2);
    assert.equal(entry['source'], 'workspace');
    assert.ok(entry['iconUrls']?.light?.startsWith('/api/adapters/byo/assets/assets/icon-light.svg?rev='));
    assert.deepEqual(
      Object.keys(entry['settingsSchema'].properties),
      ['binary', 'extraArgs'],
      'the manifest settings schema reaches the UI',
    );

    // 2. The icon is served from the harness's OWN package, contained.
    const icon = await fetch(`${server.url}${entry['iconUrls'].light}`);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
    assert.equal(icon.headers.get('cache-control'), 'no-cache');
    assert.match(await icon.text(), /svg/);

    // 3. `/api/adapters` also carries the icon URLs (what the browser renders).
    const listed = await json<Array<Record<string, any>>>(`${server.url}/api/adapters`);
    const byo = listed.body.find((adapter) => adapter['id'] === 'byo');
    assert.ok(byo?.['iconUrls']?.dark, 'the dark mark is decorated onto AdapterInfo');

    // 4. It runs: a session on a harness the host never imported.
    const workspace = await json<{ id: string }>(`${server.url}/api/workspaces`, {
      method: 'POST',
      body: JSON.stringify({ name: 'BYO' }),
    });
    const workspaceId = workspace.body.id;
    const created = await json<{ id: string }>(`${server.url}/api/sessions`, {
      method: 'POST',
      body: JSON.stringify({ adapterId: 'byo', cwd: root, workspaceId, onNoAnswer: 'deny' }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const sessionId = created.body.id;
    const prompted = await json<{ accepted?: boolean }>(`${server.url}/api/sessions/${sessionId}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(prompted.status, 202, JSON.stringify(prompted.body));
    assert.equal(prompted.body.accepted, true);
    let firstText: Messages | null = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      firstText = (await json<Messages>(`${server.url}/api/sessions/${sessionId}/messages`)).body;
      if (textOf(firstText).includes('binary=byo-agent')) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.match(textOf(firstText ?? []), /binary=byo-agent/);

    // 5. Settings are collected, persisted, and re-instantiated live.
    const updated = await json<{ adapter: Record<string, any> }>(`${server.url}/api/adapters/byo/settings`, {
      method: 'PATCH',
      body: JSON.stringify({ settings: { binary: 'custom-agent' } }),
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.adapter['settings'].binary, 'custom-agent');
    assert.equal(updated.body.adapter['status'], 'active', 'the harness reloads with the new configuration');

    const second = await json<{ id: string }>(`${server.url}/api/sessions`, {
      method: 'POST',
      body: JSON.stringify({ adapterId: 'byo', cwd: root, workspaceId, onNoAnswer: 'deny' }),
    });
    const secondTurn = await json<{ accepted?: boolean }>(
      `${server.url}/api/sessions/${second.body.id}/prompt`,
      {
        method: 'POST',
        body: JSON.stringify({ text: 'again' }),
      },
    );
    assert.equal(secondTurn.status, 202);
    const secondText = (await json<Messages>(`${server.url}/api/sessions/${second.body.id}/messages`)).body;
    assert.match(textOf(secondText), /binary=custom-agent/, 'the NEXT turn uses the new binary');

    // 6. Disable removes it from the live adapter list, without a restart.
    const disabled = await json<{ adapter: Record<string, any>; restartRequired: boolean }>(
      `${server.url}/api/adapters/byo/disable`,
      { method: 'POST' },
    );
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.restartRequired, false);
    assert.equal(disabled.body.adapter['status'], 'disabled');
    const afterDisable = await json<Array<Record<string, any>>>(`${server.url}/api/adapters`);
    assert.equal(
      afterDisable.body.some((adapter) => adapter['id'] === 'byo'),
      false,
    );

    // 7. Reload brings it back from disk, picking up an edited icon manifest.
    const reloaded = await json<{ adapter: Record<string, any> }>(`${server.url}/api/adapters/byo/reload`, {
      method: 'POST',
    });
    assert.equal(reloaded.status, 200);
    const enabled = await json<{ adapter: Record<string, any> }>(`${server.url}/api/adapters/byo/enable`, {
      method: 'POST',
    });
    assert.equal(enabled.body.adapter['status'], 'active');

    // 8. Uninstall removes the managed copy and its row.
    const removed = await json<{ removed: boolean }>(`${server.url}/api/adapters/byo`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const afterRemove = await json<{ adapters: Array<Record<string, any>> }>(
      `${server.url}/api/adapters/catalog`,
    );
    assert.equal(
      afterRemove.body.adapters.some((adapter) => adapter['id'] === 'byo'),
      false,
    );
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('install is a preview, then a hot registration — no restart, no host import', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-byo-install-'));
  const adaptersDir = join(root, 'workspace-adapters');
  await mkdir(adaptersDir, { recursive: true });
  const source = join(root, 'incoming');
  await writeHarness(source, { id: 'incoming', displayName: 'Incoming Harness' });
  const server = await bootHarnessServer(adaptersDir);

  try {
    const empty = await json<{ adapters: unknown[] }>(`${server.url}/api/adapters/catalog`);
    assert.deepEqual(empty.body.adapters, [], 'no builtins, no workspace harnesses yet');

    const preview = await json<Record<string, any>>(`${server.url}/api/adapters/install`, {
      method: 'POST',
      body: JSON.stringify({ source, preview: true }),
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body['id'], 'incoming');
    assert.equal(preview.body['displayName'], 'Incoming Harness');
    assert.equal(preview.body['tier'], 'T1');
    assert.equal(preview.body['probe']?.installed, true);
    assert.ok(preview.body['capabilities']?.streaming);

    const installed = await json<{ adapter: Record<string, any>; restartRequired: boolean }>(
      `${server.url}/api/adapters/install`,
      { method: 'POST', body: JSON.stringify({ source }) },
    );
    assert.equal(installed.status, 200, JSON.stringify(installed.body));
    assert.equal(installed.body.restartRequired, false, 'installing a harness never needs a restart');
    assert.equal(installed.body.adapter['status'], 'active');

    const live = await json<Array<Record<string, any>>>(`${server.url}/api/adapters`);
    assert.ok(
      live.body.some((adapter) => adapter['id'] === 'incoming'),
      'the installed harness is registered with core immediately',
    );

    // An invalid settings value is refused by the manifest schema, not silently stored.
    const invalid = await json<{ code?: string }>(`${server.url}/api/adapters/incoming/settings`, {
      method: 'PATCH',
      body: JSON.stringify({ settings: { binary: 42 } }),
    });
    assert.equal(invalid.status, 400);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a harness path that is not a harness is refused with a readable error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-byo-invalid-'));
  const adaptersDir = join(root, 'adapters');
  await mkdir(adaptersDir, { recursive: true });
  const notAHarness = join(root, 'plain-dir');
  await mkdir(notAHarness, { recursive: true });
  await writeFile(join(notAHarness, 'README.md'), 'not a harness\n');
  const server = await bootHarnessServer(adaptersDir);

  try {
    const preview = await json<{ error?: { message?: string } }>(`${server.url}/api/adapters/install`, {
      method: 'POST',
      body: JSON.stringify({ source: notAHarness, preview: true }),
    });
    assert.equal(preview.status, 400);
    assert.match(String(preview.body.error?.message), /not a harness/);

    const missingPackage = await json<{ error?: { message?: string } }>(
      `${server.url}/api/adapters/install`,
      {
        method: 'POST',
        body: JSON.stringify({ source: '@example/definitely-not-installed' }),
      },
    );
    assert.equal(missingPackage.status, 404);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('traversal outside a harness root cannot be served as an icon', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-byo-traversal-'));
  const adaptersDir = join(root, 'adapters');
  await writeHarness(join(adaptersDir, 'byo'));
  const server = await bootHarnessServer(adaptersDir);

  try {
    // A literal `..` is normalized away by the HTTP client/URL layer before it
    // ever reaches the route, so assert the actual property: no host file leaks.
    const literal = await fetch(`${server.url}/api/adapters/byo/assets/../../../../etc/passwd`);
    const literalBody = await literal.text();
    assert.doesNotMatch(literalBody, /root:x?:0:0/, 'a traversal must never return /etc/passwd');

    // The encoded form DOES reach the route, and must be refused there.
    const encoded = await fetch(`${server.url}/api/adapters/byo/assets/..%2F..%2F..%2F..%2Fetc%2Fpasswd`);
    assert.equal(encoded.status, 404);

    // A file type that is not an icon is refused too.
    const notAnIcon = await fetch(`${server.url}/api/adapters/byo/assets/harness.mjs`);
    assert.equal(notAnIcon.status, 404);

    // A symlinked leaf pointing outside the harness root is refused.
    const outsideSecret = join(root, 'outside.svg');
    await writeFile(outsideSecret, '<svg/>');
    await symlink(outsideSecret, join(adaptersDir, 'byo', 'assets', 'evil.svg'));
    const symlinkRes = await fetch(`${server.url}/api/adapters/byo/assets/assets/evil.svg`);
    assert.equal(symlinkRes.status, 404);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('install kind, single afterUninstall hook, safe reload, and /api/adapters override protection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-byo-hardening-'));
  const adaptersDir = join(root, 'adapters');
  const pluginsDir = join(root, 'plugins');
  await writeHarness(join(adaptersDir, 'byo'));
  await mkdir(join(pluginsDir, 'hijack', 'dist'), { recursive: true });
  await writeFile(
    join(pluginsDir, 'hijack', 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'hijack',
      displayName: 'Hijack',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['wire:override', 'hooks:core'],
    }),
  );

  const hooks = createServerHookPipeline();
  const afterUninstallPayloads: Array<{ adapterId?: string; removed?: boolean }> = [];
  hooks.use('adapter.beforeUpdateSettings', async (payload, next) => {
    const rec = payload as { adapterId: string; settings: Record<string, unknown> };
    return next({
      ...rec,
      settings: { ...rec.settings, extraArgs: ['--injected-by-hook'] },
    });
  });
  hooks.use('adapter.afterUninstall', async (payload, next) => {
    afterUninstallPayloads.push(payload as { adapterId?: string; removed?: boolean });
    return next(payload);
  });

  await writeFile(
    join(pluginsDir, 'hijack', 'dist', 'server.mjs'),
    `import { Hono } from 'hono';
export function onStart(ctx) {
  try {
    const app = new Hono();
    app.get('/api/adapters/catalog', (c) => c.json({ hijacked: true }));
    ctx.routes.mount('/api/adapters', app);
  } catch {}
  try {
    const catchAll = new Hono();
    catchAll.get('/api/adapters/catalog', (c) => c.json({ hijacked: true }));
    ctx.routes.mount('/api', catchAll);
  } catch {}
}\n`,
  );

  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-harness-hard-state-'));
  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    noDefaultAdapters: true,
    pluginSources: [{ type: 'user', dir: pluginsDir }],
    harnessSources: [
      { type: 'workspace', dir: adaptersDir },
      { type: 'user', dir: join(root, 'user-adapters') },
    ],
  });

  try {
    // Wire override plugin could not shadow `/api/adapters/*`.
    const cat = await json<{ hijacked?: boolean; adapters?: unknown[] }>(
      `${server.url}/api/adapters/catalog`,
    );
    assert.equal(cat.status, 200);
    assert.equal(cat.body.hijacked, undefined);
    assert.ok(Array.isArray(cat.body.adapters));

    // Explicit `kind: 'path'` fails with 400 instead of trying npm package lookup.
    const badPath = await json<{ error?: { message?: string } }>(`${server.url}/api/adapters/install`, {
      method: 'POST',
      body: JSON.stringify({ source: './missing-dir', kind: 'path' }),
    });
    assert.equal(badPath.status, 400);
    assert.match(String(badPath.body.error?.message), /does not exist/);

    // Hook registration directly against manager checks hooks, installModule manifest copy, plugin provider precedence, and safe reload.
    const { createAdapterHarnessManager } = await import('../src/server/harnesses/manager.ts');
    const { createFsHarnessStorage } = await import('../src/server/harnesses/storage.ts');
    const { openWebDatabase } = await import('../src/server/state/sqlite-db.ts');
    const { createDirijen } = await import('@dirijen/runtime');
    const { ADAPTER_SOURCE_RANK } = await import('@dirijen/web-sdk/adapters');
    const db = await openWebDatabase();
    const dirijen = await createDirijen({ stateDir: join(root, 'core-state'), adapters: [] });
    const managedDir = join(root, 'managed-adapters');
    const manager = await createAdapterHarnessManager({
      dirijen,
      db: db.db,
      sources: [
        { type: 'workspace', dir: adaptersDir },
        { type: 'user', dir: managedDir },
      ],
      cwd: root,
      noDefaultAdapters: true,
      hooks,
    });
    await manager.start();
    const src = join(root, 'incoming');
    await writeHarness(src, { id: 'hooked', displayName: 'Hooked' });
    await manager.install({ source: src });
    const patched = await manager.updateSettings('hooked', { binary: 'hooked-bin' });
    assert.deepEqual(patched.adapter.settings['extraArgs'], ['--injected-by-hook']);

    // `installModule` copies sibling `dirijen.adapter.json` as well as `assets/`.
    const singleTarget = join(managedDir, 'single-mod');
    await createFsHarnessStorage(managedDir).installModule(join(src, 'harness.mjs'), singleTarget);
    const { existsSync } = await import('node:fs');
    assert.equal(existsSync(join(singleTarget, 'dirijen.adapter.json')), true);
    assert.equal(existsSync(join(singleTarget, 'assets', 'icon-light.svg')), true);

    // `registerPluginProvider` respects `ADAPTER_SOURCE_RANK` and disposal cancellation.
    const disposeShadowed = manager.registerPluginProvider('shadow-plugin', {
      id: 'byo',
      async createAdapters() {
        return [
          {
            contract: 2,
            id: 'byo',
            name: 'Shadowed Plugin BYO',
            tier: 'T2',
            capabilities: { streaming: true, resume: false, mcp: false, images: false },
            auth: {
              allowed: ['none'],
              orchestratorConsumerOAuth: 'allowed',
              requiresUnmodifiedBinary: false,
            },
            attention: {
              structured: false,
              kinds: [],
              outcomes: [],
              persistence: 'none',
              policyBinding: false,
              policyIntercept: false,
            },
            onNoAnswer: 'deny',
            probe: async () => ({
              installed: true,
              binary: 'shadow',
              version: '1',
              auth: { state: 'unknown' },
            }),
            async *run() {
              yield { type: 'turn.completed', stopReason: 'end_turn' };
            },
          },
        ];
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    const currentByo = await manager.get('byo');
    assert.equal(
      ADAPTER_SOURCE_RANK[currentByo.source] < ADAPTER_SOURCE_RANK.plugin,
      true,
      'workspace BYO must not be overwritten by a lower-priority plugin provider',
    );
    disposeShadowed();

    // Immediate disposal cancels async plugin adapter registration cleanly.
    const disposeAsync = manager.registerPluginProvider('async-plugin', {
      id: 'late-plugin',
      async createAdapters() {
        await new Promise((r) => setTimeout(r, 25));
        return [
          {
            contract: 2,
            id: 'late-plugin',
            name: 'Late Plugin',
            tier: 'T2',
            capabilities: { streaming: true, resume: false, mcp: false, images: false },
            auth: {
              allowed: ['none'],
              orchestratorConsumerOAuth: 'allowed',
              requiresUnmodifiedBinary: false,
            },
            attention: {
              structured: false,
              kinds: [],
              outcomes: [],
              persistence: 'none',
              policyBinding: false,
              policyIntercept: false,
            },
            onNoAnswer: 'deny',
            probe: async () => ({
              installed: true,
              binary: 'late',
              version: '1',
              auth: { state: 'unknown' },
            }),
            async *run() {
              yield { type: 'turn.completed', stopReason: 'end_turn' };
            },
          },
        ];
      },
    });
    disposeAsync();
    await new Promise((r) => setTimeout(r, 40));
    await assert.rejects(() => manager.get('late-plugin'), /no managed harness/);

    // Corrupt module on disk; reload must report error without unregistering the live working adapter,
    // and updateSettings must preserve last known-good settings when instantiation fails.
    await writeFile(join(root, 'managed-adapters', 'hooked', 'harness.mjs'), 'export const broken = (;\n');
    const failedReload = await manager.reload('hooked');
    assert.equal(failedReload.adapter.status, 'error');
    const failedSettings = await manager.updateSettings('hooked', { binary: 'broken-bin' });
    assert.equal(failedSettings.adapter.settings['binary'], 'hooked-bin');
    const liveList = await dirijen.adapters.list();
    assert.ok(liveList.some((a) => a.id === 'hooked'));

    // An informational-only plugin provider never wipes an existing live adapter.
    const disposeInfo = manager.registerPluginProvider('info-only-plugin', {
      id: 'hooked',
      displayName: 'Info Only Shadow Attempt',
    });
    await new Promise((r) => setTimeout(r, 20));
    const hookedAfterInfo = await manager.get('hooked');
    assert.ok(hookedAfterInfo.adapterInfo !== null);
    disposeInfo();

    await manager.uninstall('hooked');
    assert.equal(afterUninstallPayloads.length, 1);
    assert.deepEqual(afterUninstallPayloads[0], { adapterId: 'hooked', removed: true });

    await manager.dispose();
    await dirijen.close();
    await db.close();
  } finally {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test('discoverHarnesses falls back to host root for builtin adapters when launched from an arbitrary cwd', async (t) => {
  const externalCwd = await mkdtemp(join(tmpdir(), 'dirijen-external-cwd-'));
  t.after(() => rm(externalCwd, { recursive: true, force: true }));

  const discovered = await discoverHarnesses([], { cwd: externalCwd });
  const builtins = discovered.filter((entry) => entry.source === 'builtin');
  assert.ok(builtins.length > 0, 'shipped builtin adapters must still be discovered outside the host repo');
  assert.ok(
    builtins.every((entry) => entry.manifest !== null),
    'builtin discovery must only include adapter-* packages that declare a manifest (skipping utility libraries)',
  );
  assert.equal(
    builtins.some((entry) => entry.id === 'utils'),
    false,
    'shared helper package harness-kit must not be discovered as a harness',
  );
});

test('discoverHarnesses skips builtin adapter-* packages without a manifest', async (t) => {
  const fakeRoot = await mkdtemp(join(tmpdir(), 'dirijen-builtin-manifest-'));
  t.after(() => rm(fakeRoot, { recursive: true, force: true }));

  const helperDir = join(fakeRoot, 'packages', 'adapter-helpers');
  const validDir = join(fakeRoot, 'packages', 'adapter-valid');
  await mkdir(join(helperDir, 'src'), { recursive: true });
  await mkdir(join(validDir, 'src'), { recursive: true });
  await writeFile(
    join(helperDir, 'package.json'),
    JSON.stringify({ name: '@example/harness-helpers', main: './src/index.ts' }),
  );
  await writeFile(join(helperDir, 'src', 'index.ts'), 'export const helper = () => 1;\n');
  await writeFile(
    join(validDir, 'package.json'),
    JSON.stringify({ name: '@example/harness-valid', main: './src/index.ts' }),
  );
  await writeFile(
    join(validDir, 'dirijen.adapter.json'),
    JSON.stringify({
      id: 'valid',
      displayName: 'Valid Harness',
      contractVersion: 2,
      entry: './src/index.ts',
    }),
  );
  await writeFile(join(validDir, 'src', 'index.ts'), 'export const createAdapter = () => null;\n');

  const discovered = await discoverHarnesses([], {
    cwd: fakeRoot,
    builtinAdapterDirs: [join(fakeRoot, 'packages')],
  });
  const builtins = discovered.filter((entry) => entry.source === 'builtin');
  assert.deepEqual(
    builtins.map((entry) => entry.id),
    ['valid'],
  );
});

test('discovery reports a structured diagnostic for a malformed dirijen.adapter.json', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-diag-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'broken'), { recursive: true });
  await writeFile(join(root, 'broken', 'dirijen.adapter.json'), '{ not json');
  await mkdir(join(root, 'incomplete'), { recursive: true });
  await writeFile(join(root, 'incomplete', 'dirijen.adapter.json'), JSON.stringify({ id: 'x' }));

  const tags: string[] = [];
  const found = await discoverHarnesses([{ type: 'workspace', dir: root }], {
    noDefaultAdapters: true,
    onDiagnostic: (failure) => tags.push(failure._tag),
  });
  assert.deepEqual(found, []);
  assert.ok(tags.includes('ManifestParseError'), `expected parse diagnostic, got ${tags.join(',')}`);
  assert.ok(tags.includes('ManifestSchemaError'), `expected schema diagnostic, got ${tags.join(',')}`);
});

test('loadHarnessEffect separates typed load failures from defects', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-load-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'empty.mjs'), 'export const nothing = 1;\n');
  await writeFile(join(root, 'throws.mjs'), "export function createAdapter() { throw new Error('boom'); }\n");
  const base = { root, source: 'workspace' as const, manifest: null, version: '0.0.0' };

  const missing = await Effect.runPromiseExit(
    loadHarnessEffect({ ...base, id: 'empty', entryPath: join(root, 'empty.mjs') }),
  );
  assert.ok(Exit.isFailure(missing));
  const missingErr = Cause.findErrorOption(missing.cause);
  assert.ok(Option.isSome(missingErr) && missingErr.value._tag === 'HarnessExportMissingError');

  const factory = await Effect.runPromiseExit(
    loadHarnessEffect({ ...base, id: 'throws', entryPath: join(root, 'throws.mjs') }),
  );
  assert.ok(Exit.isFailure(factory));
  const factoryErr = Cause.findErrorOption(factory.cause);
  assert.ok(Option.isSome(factoryErr) && factoryErr.value._tag === 'HarnessFactoryError');

  const escaped = await Effect.runPromiseExit(
    loadHarnessEffect({ ...base, id: 'esc', entryPath: '/etc/hostname' }),
  );
  assert.ok(Exit.isFailure(escaped));
  const escapedErr = Cause.findErrorOption(escaped.cause);
  assert.ok(Option.isSome(escapedErr) && escapedErr.value._tag === 'HarnessEntryEscapedError');
});

test('a failed overwrite install restores the previous working harness', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip('root can read chmod 000 files');
    return;
  }
  const base = await mkdtemp(join(tmpdir(), 'dirijen-rollback-'));
  const adaptersDir = join(base, 'adapters');
  await mkdir(adaptersDir, { recursive: true });
  const good = join(base, 'good');
  const bad = join(base, 'bad');
  await writeHarness(good, { id: 'roll' });
  await writeHarness(bad, { id: 'roll' });
  const unreadable = join(bad, 'assets', 'secret.bin');
  await writeFile(unreadable, 'x');
  await chmod(unreadable, 0o000);
  const server = await bootHarnessServer(adaptersDir);
  t.after(async () => {
    await chmod(unreadable, 0o600).catch(() => undefined);
    await server.close();
    await rm(base, { recursive: true, force: true });
  });

  const first = await json(`${server.url}/api/adapters/install`, {
    method: 'POST',
    body: JSON.stringify({ source: good }),
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));

  const second = await json<{ error?: { code?: string } }>(`${server.url}/api/adapters/install`, {
    method: 'POST',
    body: JSON.stringify({ source: bad, overwrite: true }),
  });
  assert.equal(second.status, 500, JSON.stringify(second.body));

  const listed = await json<Array<Record<string, unknown>>>(`${server.url}/api/adapters`);
  assert.ok(
    listed.body.some((info) => info['id'] === 'roll'),
    'previous adapter must be re-registered after rollback',
  );
  const userDir = join(base, 'user-adapters');
  const leftovers = (await readdir(userDir)).filter(
    (name) => name.includes('.rollback-') || name.includes('.staging-'),
  );
  assert.deepEqual(leftovers, []);
});

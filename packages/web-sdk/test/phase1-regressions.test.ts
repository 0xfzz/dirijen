import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  getActiveScope,
  getScopeRuntimeSnapshot,
  setActiveScope,
  subscribeScopeRuntime,
} from '../src/client/plugins/scope-tree.ts';
import { createPluginStorageAccess, type PluginStorageAccess } from '../src/client/plugins/storage.ts';
import {
  createBrowserStorage,
  createMemoryStorage,
  readStorageItem,
  writeStorageItem,
} from '../src/client/runtime/storage.ts';
import { HOST_API_VERSION } from '../src/contracts/version.ts';
import { satisfiesApiVersion } from '../src/plugins/lifecycle-types.ts';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SDK_ROOT = join(TEST_DIR, '..');

test('setActiveScope notifies for every scope field including run/participant/channel/meta', () => {
  setActiveScope({});
  let ticks = 0;
  const unsub = subscribeScopeRuntime(() => {
    ticks += 1;
  });
  const base = getScopeRuntimeSnapshot();
  const fields: Array<[keyof ReturnType<typeof getActiveScope>, unknown]> = [
    ['scopeId', 'scope-a'],
    ['workspaceId', 'workspace-a'],
    ['paneId', 'pane-a'],
    ['paneSlotIndex', 2],
    ['sessionId', 'session-a'],
    ['runId', 'run-a'],
    ['participantId', 'participant-a'],
    ['channelSlug', 'channel-a'],
    ['surface', 'surface-a'],
    ['targetId', 'target-a'],
    ['meta', { key: 'a' }],
  ];
  for (const [field, value] of fields) {
    const current = getActiveScope();
    const before = getScopeRuntimeSnapshot();
    setActiveScope({ ...current, [field]: value });
    assert.equal(getScopeRuntimeSnapshot(), before + 1, `${field} change must notify`);
    assert.equal((getActiveScope() as Record<string, unknown>)[field], value);
  }
  const settled = getScopeRuntimeSnapshot();
  setActiveScope(getActiveScope());
  assert.equal(getScopeRuntimeSnapshot(), settled, 'identical scope is still a no-op');
  assert.equal(ticks, fields.length);
  assert.ok(settled >= base + fields.length);
  unsub();
  setActiveScope({});
});

test('createBrowserStorage fallback memory stores are isolated per call', () => {
  const hadWindow = 'window' in globalThis;
  const originalWindow = (globalThis as { window?: unknown }).window;
  try {
    delete (globalThis as { window?: unknown }).window;
    const first = createBrowserStorage();
    const second = createBrowserStorage();
    writeStorageItem(first, 'same-key', 'first');
    writeStorageItem(second, 'same-key', 'second');
    assert.equal(readStorageItem(first, 'same-key'), 'first');
    assert.equal(readStorageItem(second, 'same-key'), 'second');
    writeStorageItem(first, 'only-first', '1');
    assert.equal(readStorageItem(second, 'only-first'), null);
  } finally {
    if (hadWindow) (globalThis as { window?: unknown }).window = originalWindow;
    else delete (globalThis as { window?: unknown }).window;
  }
});

test('plugin KV remote set/delete roll back optimistic cache when the wire fails', async () => {
  let failNextSet = false;
  let failNextDelete = false;
  const client = {
    kvGet: async () => ({ scope: 'global' as const, key: 'k', value: 'before' }),
    kvSet: async (pluginId: string, input: { key: string; scope?: string; value: unknown }) => {
      if (failNextSet) throw new Error('set failed');
      return { scope: input.scope ?? 'global', key: input.key, value: input.value, pluginId };
    },
    kvDelete: async () => {
      if (failNextDelete) throw new Error('delete failed');
      return { deleted: true };
    },
  };
  const storage: PluginStorageAccess = createPluginStorageAccess({
    pluginId: 'rollback-plugin',
    allowedRemote: () => true,
    client: client as never,
    localStorage: createMemoryStorage(),
    registerDisposer: () => {},
  });
  let notifications = 0;
  const unsubSet = storage.subscribe('setting', 'global', () => {
    notifications += 1;
  });
  const unsubDelete = storage.subscribe('removable', 'global', () => {
    notifications += 1;
  });

  await storage.set('setting', 'before', 'global');
  failNextSet = true;
  let setFailed = false;
  try {
    await storage.set('setting', 'after', 'global');
  } catch (error) {
    setFailed = error instanceof Error && error.message === 'set failed';
  }
  assert.equal(setFailed, true);
  assert.equal(storage.getSync('setting', 'global'), 'before');
  assert.equal(storage.isLoaded('setting', 'global'), true);

  failNextSet = false;
  await storage.set('removable', 'keep-me', 'global');
  failNextDelete = true;
  let deleteFailed = false;
  try {
    await storage.delete('removable', 'global');
  } catch (error) {
    deleteFailed = error instanceof Error && error.message === 'delete failed';
  }
  assert.equal(deleteFailed, true);
  assert.equal(storage.getSync('removable', 'global'), 'keep-me');
  assert.equal(storage.isLoaded('removable', 'global'), true);
  // seed + optimistic + rollback for each key
  assert.equal(notifications, 6);
  unsubSet();
  unsubDelete();
});

test('scaffolded plugin template renders the host api version and boots with scoped KV', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dirijen-plugin-scaffold-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const script = join(SDK_ROOT, 'scripts', 'create-plugin.mjs');
  const result = spawnSync('bun', [script, 'Smoke Demo'], { cwd: temp, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const pluginRoot = join(temp, 'plugins', 'smoke-demo');
  const pkg = JSON.parse(await readFile(join(pluginRoot, 'package.json'), 'utf8')) as {
    name: string;
    dirijen: { id: string; apiVersion: string; capabilities: string[] };
  };
  assert.equal(pkg.name, '@dirijen-plugins/smoke-demo');
  assert.equal(pkg.dirijen.id, 'smoke-demo');
  assert.equal(satisfiesApiVersion(pkg.dirijen.apiVersion, HOST_API_VERSION), true, pkg.dirijen.apiVersion);
  assert.ok(pkg.dirijen.capabilities.includes('storage:kv'));

  const serverSource = await readFile(join(pluginRoot, 'src', 'server.ts'), 'utf8');
  assert.ok(!serverSource.includes('scopedDb.migrate'), 'template must not require privileged db:own-tables');
  const module = (await import(`${pathToFileURL(join(pluginRoot, 'src', 'server.ts')).href}?t=1`)) as {
    onLoad(ctx: unknown): Promise<void>;
    onStart(ctx: unknown): Promise<void>;
  };
  const entries = new Map<string, unknown>();
  const ctx = {
    scopedDb: {
      get: (key: string) => entries.get(key),
      set: (key: string, value: unknown) => {
        entries.set(key, value);
      },
    },
  };
  await module.onLoad(ctx);
  assert.equal(entries.get('initialized'), true);
});

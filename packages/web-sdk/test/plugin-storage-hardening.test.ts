import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as v from 'valibot';
import {
  createPluginSettingsAccess,
  createPluginSettingsStore,
  createPluginStorageAccess,
  hydratePluginSettings,
} from '../src/client/plugins/storage.ts';
import { createMemoryStorage } from '../src/client/runtime/storage.ts';

test('plugin settings typed reads validate through schemas/decoders', () => {
  const settings = createPluginSettingsAccess({
    pluginId: 'plug-settings-validate',
    registerDisposer: () => {},
  });
  hydratePluginSettings('plug-settings-validate', { greeting: 'hi', count: 2 });

  assert.deepEqual(settings.get(), { greeting: 'hi', count: 2 });
  const greeting = settings.get(v.object({ greeting: v.string() }));
  assert.equal(greeting?.greeting, 'hi');
  assert.equal(settings.get(v.object({ greeting: v.number() })), undefined);
  assert.equal(
    settings.get((value) => (typeof value === 'string' ? value : undefined)),
    undefined,
  );
  assert.equal(
    settings.get((value) =>
      typeof value === 'object' && value !== null && !Array.isArray(value) ? 'ok' : undefined,
    ),
    'ok',
  );
});

test('plugin KV reads are schema/codec aware and reject malformed payloads', async () => {
  const local = createMemoryStorage();
  const remoteValues = new Map<string, unknown>();
  const client = {
    kvGet: async (_pluginId: string, opts?: { readonly scope?: string; readonly key?: string }) => ({
      scope: opts?.scope ?? 'global',
      key: opts?.key ?? '',
      value: remoteValues.get(`${opts?.scope ?? 'global'}:${opts?.key ?? ''}`),
    }),
    kvSet: async (
      _pluginId: string,
      body: { readonly scope?: string; readonly key: string; readonly value: unknown },
    ) => {
      remoteValues.set(`${body.scope ?? 'global'}:${body.key}`, body.value);
      return { scope: body.scope ?? 'global', key: body.key, value: body.value };
    },
    kvDelete: async (_pluginId: string, opts: { readonly scope?: string; readonly key: string }) => ({
      deleted: remoteValues.delete(`${opts.scope ?? 'global'}:${opts.key}`),
    }),
    call: async () => {
      throw new Error('call fallback should not be used');
    },
  };
  const storage = createPluginStorageAccess({
    pluginId: 'plug-kv-validate',
    allowedRemote: () => true,
    client: client as never,
    localStorage: local,
    registerDisposer: () => {},
  });

  const countSchema = v.object({ count: v.number() });
  const decodeCount = (value: unknown): number | undefined => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const count = Reflect.get(value, 'count');
    return typeof count === 'number' ? count : undefined;
  };

  // Local: valid, malformed JSON, and wrong shapes.
  await storage.set('good', { count: 2 }, 'local');
  assert.deepEqual(storage.getSync('good', 'local'), { count: 2 });
  assert.deepEqual(storage.getSync('good', 'local', countSchema), { count: 2 });
  assert.equal(storage.getSync('good', 'local', decodeCount), 2);

  local.setItem('dirijen:plugin:plug-kv-validate:kv:wrong', JSON.stringify({ count: 'two' }));
  assert.deepEqual(storage.getSync('wrong', 'local'), { count: 'two' });
  assert.equal(storage.getSync('wrong', 'local', countSchema), undefined);
  assert.deepEqual(await storage.get('wrong', 'local'), { count: 'two' });
  assert.equal(await storage.get('wrong', 'local', countSchema), undefined);
  assert.equal(await storage.get('wrong', 'local', decodeCount), undefined);

  local.setItem('dirijen:plugin:plug-kv-validate:kv:corrupt', '{not-json');
  assert.equal(storage.getSync('corrupt', 'local'), undefined);
  assert.equal(storage.getSync('corrupt', 'local', countSchema), undefined);
  assert.equal(await storage.load('corrupt', 'local', countSchema), undefined);

  // Remote: untyped reads stay unknown; typed reads reject the wrong shape.
  remoteValues.set('global:bad-remote', { count: 'two' });
  assert.deepEqual(await storage.load('bad-remote', 'global'), { count: 'two' });
  assert.equal(await storage.load('bad-remote', 'global', countSchema), undefined);
  assert.equal(await storage.load('bad-remote', 'global', decodeCount), undefined);
  assert.equal(storage.getSync('bad-remote', 'global', countSchema), undefined);

  await storage.set('good-remote', { count: 5 }, 'global');
  assert.deepEqual(await storage.load('good-remote', 'global', countSchema), { count: 5 });
  assert.equal(await storage.load('good-remote', 'global', decodeCount), 5);
});

test('plugin settings and KV route through narrow PluginsApi slices instead of raw call URLs', async () => {
  const events: string[] = [];
  const store = createPluginSettingsStore();
  const plugins = {
    saveSettings: async (id: string, settings: Record<string, unknown>) => {
      events.push(`save:${id}:${String(settings.theme)}`);
      return { plugin: null } as never;
    },
    kvGet: async (id: string, opts?: { readonly scope?: string; readonly key?: string }) => {
      events.push(`get:${id}:${opts?.scope ?? 'global'}:${opts?.key ?? ''}`);
      return { scope: (opts?.scope ?? 'global') as never, key: opts?.key ?? '', value: 'from-port' };
    },
    kvSet: async (
      id: string,
      body: { readonly scope?: string; readonly key: string; readonly value: unknown },
    ) => {
      events.push(`set:${id}:${body.scope ?? 'global'}:${body.key}:${String(body.value)}`);
      return { scope: (body.scope ?? 'global') as never, key: body.key, value: body.value };
    },
    kvDelete: async (id: string, opts: { readonly scope?: string; readonly key: string }) => {
      events.push(`delete:${id}:${opts.scope ?? 'global'}:${opts.key}`);
      return { deleted: true };
    },
  };
  const poisonedClient = {
    call: async () => {
      throw new Error('raw call fallback must not be used when PluginsApi slices exist');
    },
  };

  const settings = createPluginSettingsAccess({
    pluginId: 'port-plugin',
    settings: store,
    plugins,
    client: poisonedClient,
    registerDisposer: () => {},
  });
  await settings.update({ theme: 'dark' });
  assert.deepEqual(settings.get(), { theme: 'dark' });

  const storage = createPluginStorageAccess({
    pluginId: 'port-plugin',
    allowedRemote: () => true,
    plugins,
    client: poisonedClient,
    localStorage: createMemoryStorage(),
    registerDisposer: () => {},
  });
  assert.equal(await storage.load('k', 'session:s1'), 'from-port');
  await storage.set('k', 'v', 'session:s1');
  await storage.delete('k', 'session:s1');
  assert.deepEqual(events, [
    'save:port-plugin:dark',
    'get:port-plugin:session:s1:k',
    'set:port-plugin:session:s1:k:v',
    'delete:port-plugin:session:s1:k',
  ]);
});

test('plugin KV delete attaches SSE listener for remote scopes', async () => {
  let subscriptions = 0;
  let disposed = 0;
  const plugins = {
    saveSettings: async () => ({ plugin: null }) as never,
    kvGet: async () => ({ scope: 'global' as const, key: 'k', value: undefined }),
    kvSet: async () => ({ scope: 'global' as const, key: 'k', value: undefined }),
    kvDelete: async () => ({ deleted: true }),
  };
  const storage = createPluginStorageAccess({
    pluginId: 'delete-sse-plugin',
    allowedRemote: () => true,
    plugins,
    events: {
      subscribe: () => {
        subscriptions += 1;
        return () => {
          disposed += 1;
        };
      },
    },
    localStorage: createMemoryStorage(),
    registerDisposer: (fn) => {
      void fn;
    },
  });

  await storage.delete('k', 'local');
  assert.equal(subscriptions, 0);
  await storage.delete('k', 'global');
  assert.equal(subscriptions, 1);
  assert.equal(disposed, 0);
});

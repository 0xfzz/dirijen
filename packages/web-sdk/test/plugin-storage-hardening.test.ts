import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as v from 'valibot';
import {
  createPluginSettingsAccess,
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

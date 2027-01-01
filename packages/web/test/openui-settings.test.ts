/**
 * Server persistence, HTTP routes, SSE broadcast, and client store tests for
 * the OpenUI feature toggle (`openui_config`).
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Dirijen } from '@dirijen/protocol';
import type { StreamItem } from '@dirijen/web-sdk';
import type { EventHub } from '../src/client/hooks/event-hub.ts';
import {
  getOpenUiConfig,
  hydrateOpenUiConfig,
  setOpenUiConfigLocal,
  shouldRenderOpenUiFence,
} from '../src/client/lib/openui-config.ts';
import { createClientState } from '../src/server/client-state.ts';
import { createPluginEventBus } from '../src/server/plugins/events.ts';
import { OPENUI_CONFIG_EVENT_TYPE } from '../src/server/routes/openui.ts';
import {
  decodeOpenUiConfigRow,
  decodeStoredOpenUiConfigJson,
  OPENUI_CONFIG_SETTING_KEY,
  sanitizeStoredOpenUiConfig,
} from '../src/server/state/openui-config.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { createSqliteStateStore } from '../src/server/state/store.ts';
import { createWireApp } from '../src/server/wire.ts';

function fakeDirijen(): Dirijen {
  return {
    events: {
      subscribe: () => () => {},
      history: async () => [],
    },
    sessions: {
      list: async () => [],
    },
  } as unknown as Dirijen;
}

test('openui_config defaults OFF, persists in web_settings, and recovers malformed rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-openui-'));
  try {
    const store1 = createSqliteStateStore(dir);
    assert.equal(await store1.loadOpenUiConfig?.(), null);
    const state1 = await createClientState(dir, store1);
    assert.deepEqual(state1.getOpenUiConfig(), { enabled: false });

    const saved = await state1.setOpenUiConfig({ enabled: true });
    assert.deepEqual(saved, { enabled: true });
    await state1.close();

    // Fresh reopen reads persisted value from SQLite.
    const state2 = await createClientState(dir);
    assert.deepEqual(state2.getOpenUiConfig(), { enabled: true });
    await state2.close();

    // Malformed DB payload fails closed to disabled.
    const webDb = await openWebDatabase(dir, true);
    webDb.db
      .prepare('UPDATE web_settings SET value_json = ? WHERE key = ?')
      .run('not-json', OPENUI_CONFIG_SETTING_KEY);
    await webDb.close();

    const state3 = await createClientState(dir);
    assert.deepEqual(state3.getOpenUiConfig(), { enabled: false });
    await state3.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('decode helpers validate openui_config shapes safely', () => {
  assert.deepEqual(decodeOpenUiConfigRow({ value_json: '{"enabled":true}' }), {
    ok: true,
    value: '{"enabled":true}',
  });
  assert.equal(decodeOpenUiConfigRow({ value_json: 123 }).ok, false);
  assert.deepEqual(decodeStoredOpenUiConfigJson('{"enabled":true}'), { ok: true, value: { enabled: true } });
  assert.deepEqual(decodeStoredOpenUiConfigJson('{"enabled":"yes"}'), {
    ok: true,
    value: { enabled: false },
  });
  assert.equal(decodeStoredOpenUiConfigJson('{bad').ok, false);
  assert.deepEqual(sanitizeStoredOpenUiConfig(null), { enabled: false });
});

test('GET/PUT /api/settings/openui persists config and publishes SSE event', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-openui-route-'));
  try {
    const clientState = await createClientState(dir);
    const pluginEvents = createPluginEventBus();
    const published: Array<{ pluginId: string; type: string; data: unknown }> = [];
    pluginEvents.subscribe((event) => {
      published.push({ pluginId: event.pluginId, type: event.type, data: event.data });
    });

    const { app, dispose } = createWireApp({
      dirijen: fakeDirijen(),
      clientState,
      pluginEvents,
      version: '0.0.0-test',
    });

    try {
      const initial = await app.request('/api/settings/openui');
      assert.equal(initial.status, 200);
      assert.deepEqual(await initial.json(), { enabled: false });

      const bad = await app.request('/api/settings/openui', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: 'nope' }),
      });
      assert.equal(bad.status, 400);

      const updated = await app.request('/api/settings/openui', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(updated.status, 200);
      assert.deepEqual(await updated.json(), { enabled: true });
      assert.deepEqual(published, [
        { pluginId: 'host', type: OPENUI_CONFIG_EVENT_TYPE, data: { enabled: true } },
      ]);
    } finally {
      await dispose();
      await clientState.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('hydrateOpenUiConfig loads initial state and updates on SSE openui.config.updated', async () => {
  setOpenUiConfigLocal({ enabled: false });
  const listeners = new Set<(item: StreamItem) => void>();
  const events: EventHub = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    observeStatus: () => () => {},
    status: () => ({ connected: true, error: null, lastSeq: 0 }),
    recent: () => [],
    close: () => listeners.clear(),
  };

  const stop = hydrateOpenUiConfig({ openUiConfig: async () => ({ enabled: true }) }, events);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(getOpenUiConfig(), { enabled: true });
  assert.equal(shouldRenderOpenUiFence(true, 'openui'), true);
  assert.equal(shouldRenderOpenUiFence(true, 'OPENUI-LANG'), true);
  assert.equal(shouldRenderOpenUiFence(false, 'openui'), false);

  for (const listener of listeners) {
    listener({
      stream: 'plugin',
      seq: 1,
      at: Date.now(),
      sessionId: null,
      pluginId: 'host',
      event: { type: OPENUI_CONFIG_EVENT_TYPE, data: { enabled: false } },
    });
  }
  assert.deepEqual(getOpenUiConfig(), { enabled: false });
  stop();
});

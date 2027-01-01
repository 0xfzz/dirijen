import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assetMimeTypeFor,
  extensionForMimeType,
  type PluginBootstrapResponse,
  type PluginInstallPreview,
  type PluginListResponse,
  type PluginSnapshot,
  resolveAttachmentMediaType,
} from '@dirijen/web-sdk';
import {
  createClient,
  createPluginsApi,
  type PluginsApiWithBootstrap,
  type WireClient,
} from '@dirijen/web-sdk/client';
import {
  getViewportWidth,
  isCoarsePointer,
  isViewportAtLeast,
  isViewportBelow,
  isWideViewport,
  matchesMediaQuery,
  SPLIT_PANEL_VIEWPORT_WIDTH,
  TABLET_VIEWPORT_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from '@dirijen/web-sdk/client/runtime/responsive';
import type { PluginSnapshot as ContractsSnapshot, PluginBootstrapEntry } from '@dirijen/web-sdk/contracts';
import type { PluginSnapshot as PluginsSnapshot } from '@dirijen/web-sdk/plugins';
import type { PluginSnapshot as ServerSnapshot } from '@dirijen/web-sdk/server';
import { fixtureFor } from './wire-fixtures.ts';

test('PluginSnapshot and plugin DTOs are shared across contracts, root, plugins, and server subpaths', () => {
  const sample: ContractsSnapshot = {
    id: 'demo',
    displayName: 'Demo',
    version: '1.0.0',
    sourceType: 'user',
    sourcePath: '/workspace/plugins/demo',
    layer: 'user',
    priority: 100,
    loadOrder: 0,
    enabled: true,
    status: 'active',
    lastError: null,
    capabilities: ['ui:slots'],
    requires: [],
    after: [],
    before: [],
    settingsSchema: undefined,
    settings: {},
    grantedCaps: ['ui:slots'],
  };
  const a: PluginSnapshot = sample;
  const b: PluginsSnapshot = sample;
  const c: ServerSnapshot = sample;
  const entry: PluginBootstrapEntry = {
    id: a.id,
    layer: b.layer,
    priority: c.priority,
    loadOrder: 0,
  };
  const preview: PluginInstallPreview = {
    id: 'demo',
    displayName: 'Demo',
    version: '1.0.0',
    capabilities: [],
    requires: [],
    settingsSchema: null,
    sourcePath: '/workspace/plugins/demo',
  };
  const listResp: PluginListResponse = { plugins: [sample], safeMode: false };
  const bootResp: PluginBootstrapResponse = { plugins: [entry], safeMode: false };
  assert.equal(listResp.plugins.length, 1);
  assert.equal(bootResp.plugins[0]?.id, 'demo');
  assert.equal(preview.id, 'demo');
});

test('PluginsApi is wired into WireClient and issues expected control-plane requests', async () => {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return new Response(JSON.stringify(fixtureFor(method, url, init?.body).body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const client: WireClient = createClient({ baseUrl: 'http://localhost:8788', fetchImpl: fakeFetch });

  await client.list({ status: 'active' });
  await client.pluginBootstrap?.({ safeMode: true });
  await client.enable('my-plugin');
  await client.disable('my-plugin');
  await client.reorder(['a', 'b']);
  await client.saveSettings('my-plugin', { threshold: 5 });
  await client.previewInstall({ path: '/workspace/plugins/x', overwrite: true });
  await client.install({ path: '/workspace/plugins/x', overwrite: true });
  await client.uninstall('my-plugin');

  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      'GET http://localhost:8788/api/plugins?status=active',
      'GET http://localhost:8788/api/plugins/bootstrap?safeMode=1',
      'POST http://localhost:8788/api/plugins/my-plugin/enable',
      'POST http://localhost:8788/api/plugins/my-plugin/disable',
      'POST http://localhost:8788/api/plugins/reorder',
      'PATCH http://localhost:8788/api/plugins/my-plugin/settings',
      'POST http://localhost:8788/api/plugins/install',
      'POST http://localhost:8788/api/plugins/install',
      'DELETE http://localhost:8788/api/plugins/my-plugin',
    ],
  );
  assert.deepEqual(calls[4]?.body, { order: ['a', 'b'] });
  assert.deepEqual(calls[5]?.body, { settings: { threshold: 5 } });
  assert.deepEqual(calls[6]?.body, { path: '/workspace/plugins/x', overwrite: true, preview: true });
  assert.deepEqual(calls[7]?.body, { path: '/workspace/plugins/x', overwrite: true, preview: false });
  assert.equal(typeof createPluginsApi, 'function');
  assert.equal(typeof (client as Partial<PluginsApiWithBootstrap>).pluginBootstrap, 'function');
});

test('responsive helpers are SSR-safe without window and expose breakpoint constants', () => {
  assert.equal(TABLET_VIEWPORT_WIDTH, 768);
  assert.equal(WIDE_VIEWPORT_WIDTH, 900);
  assert.equal(SPLIT_PANEL_VIEWPORT_WIDTH, 1_200);
  assert.equal(getViewportWidth(1024), 1024);
  assert.equal(matchesMediaQuery('(min-width: 768px)', false), false);
  assert.equal(isCoarsePointer(), false);
  assert.equal(isViewportAtLeast(768), false);
  assert.equal(isViewportBelow(1040), false);
  assert.equal(isWideViewport(900), true);
  assert.equal(isWideViewport(899), false);
});

test('consolidated MIME helpers cover static/plugin assets and attachment extensions', () => {
  assert.equal(assetMimeTypeFor('app.js'), 'text/javascript; charset=utf-8');
  assert.equal(assetMimeTypeFor('font.woff2'), 'font/woff2');
  assert.equal(assetMimeTypeFor('module.wasm'), 'application/wasm');
  assert.equal(assetMimeTypeFor('unknown.xyz'), 'application/octet-stream');
  assert.equal(extensionForMimeType('image/png; charset=binary'), '.png');
  assert.equal(extensionForMimeType('application/pdf'), '.pdf');
  assert.equal(extensionForMimeType('application/x-unknown'), '');
  assert.equal(resolveAttachmentMediaType('', 'flow.drawio'), 'text/plain');
  assert.equal(resolveAttachmentMediaType('application/octet-stream', 'flow.drawio'), 'text/plain');
  assert.equal(resolveAttachmentMediaType('application/octet-stream', 'photo.webp'), 'image/webp');
  assert.equal(resolveAttachmentMediaType('image/png; charset=binary', 'shot.png'), 'image/png');
  assert.equal(
    resolveAttachmentMediaType('application/octet-stream', 'archive.xyz'),
    'application/octet-stream',
  );
});

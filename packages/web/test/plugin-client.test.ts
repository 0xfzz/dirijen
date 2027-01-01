import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '@dirijen/web-sdk';
import { createClientPluginSdk, getClientPluginCapabilities } from '@dirijen/web-sdk/client';
import type { PluginBootstrapResponse, PluginSnapshot } from '@dirijen/web-sdk/contracts';
import { createDisplayAdapter } from '@dirijen/web-sdk/display';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DisplayAdapterProvider,
  DisplaySessionProvider,
  DisplayTarget,
} from '../src/client/display/adapter.tsx';
import {
  canShowSidebarAndWideInspector,
  isDesktopViewportWidth,
  isWideViewport,
  SIDEBAR_WIDE_INSPECTOR_MIN_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from '../src/client/lib/viewport.ts';
import { bootstrapPlugins, disposePluginClient, isBrowserSafeMode } from '../src/client/plugins/bootstrap.ts';
import type { PluginDomPort } from '../src/client/plugins/plugin-dom.ts';

function makeSnapshot(overrides: Partial<PluginSnapshot> = {}): PluginSnapshot {
  return {
    id: 'demo-plugin',
    displayName: 'Demo Plugin',
    version: '1.0.0',
    sourceType: 'user',
    sourcePath: '/workspace/plugins/demo-plugin',
    layer: 'user',
    priority: 100,
    loadOrder: 0,
    enabled: true,
    status: 'active',
    lastError: null,
    capabilities: ['ui:slots', 'ui:override'],
    requires: [],
    after: [],
    before: [],
    settingsSchema: undefined,
    settings: {},
    grantedCaps: ['ui:slots'],
    ...overrides,
  };
}

test('bootstrapPlugins uses explicit pluginBootstrap on a narrow PluginsApi port without global fetch', async (t) => {
  const originalFetch = globalThis.fetch;
  let globalFetchCalled = false;
  globalThis.fetch = (async () => {
    globalFetchCalled = true;
    throw new Error('global fetch should not be called');
  }) as unknown as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    disposePluginClient('demo-plugin');
    disposePluginClient('builtin-plugin');
  });

  const calls: string[] = [];
  const api = {
    list: async () => {
      calls.push('list');
      return {
        plugins: [
          makeSnapshot({ id: 'demo-plugin', layer: 'user', grantedCaps: ['ui:slots'] }),
          makeSnapshot({ id: 'builtin-plugin', layer: 'builtin', grantedCaps: ['ui:override'] }),
        ],
        safeMode: false,
      };
    },
    pluginBootstrap: async (opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse> => {
      calls.push(`pluginBootstrap:${String(opts?.safeMode)}`);
      return {
        plugins: [
          {
            id: 'demo-plugin',
            layer: 'user',
            priority: 100,
            loadOrder: 0,
            capabilities: ['ui:slots', 'ui:override'],
          },
          {
            id: 'builtin-plugin',
            layer: 'builtin',
            priority: 10,
            loadOrder: 1,
          },
        ],
        safeMode: false,
      };
    },
    disable: async () => {
      throw new Error('unexpected disable');
    },
  };

  const results = await bootstrapPlugins({
    client: api,
    safeMode: false,
    sdkFactory: (pluginId) =>
      createClientPluginSdk({
        pluginId,
        displayAdapter: {} as never,
        client: api as never,
        events: { subscribe: () => () => {} } as never,
      }),
  });

  assert.equal(globalFetchCalled, false);
  assert.deepEqual(calls.sort(), ['list', 'pluginBootstrap:false']);
  assert.deepEqual(results, [
    { id: 'demo-plugin', ok: true },
    { id: 'builtin-plugin', ok: true },
  ]);
  // Grants come from `list()` (`grantedCaps`), not raw manifest `capabilities`.
  const demoCaps = getClientPluginCapabilities('demo-plugin');
  assert.equal(demoCaps?.has('ui:slots'), true);
  assert.equal(demoCaps?.has('ui:override'), false);

  // In safe mode, only builtin plugins are activated.
  const safeResults = await bootstrapPlugins({
    client: api,
    safeMode: true,
    sdkFactory: (pluginId) =>
      createClientPluginSdk({
        pluginId,
        displayAdapter: {} as never,
        client: api as never,
        events: { subscribe: () => () => {} } as never,
      }),
  });
  assert.deepEqual(safeResults, [{ id: 'builtin-plugin', ok: true }]);
});

test('bootstrapPlugins surfaces PluginsApi errors cleanly', async () => {
  const api = {
    list: async () => ({ plugins: [], safeMode: false }),
    pluginBootstrap: async (): Promise<PluginBootstrapResponse> => {
      throw new Error('control-plane offline');
    },
    disable: async () => {
      throw new Error('unused');
    },
  };

  const results = await bootstrapPlugins({
    client: api,
    sdkFactory: () => {
      throw new Error('should not construct sdk');
    },
  });
  assert.deepEqual(results, [{ id: '<bootstrap>', ok: false, error: 'control-plane offline' }]);
});

test('plugin bootstrap styles and safe mode use the injected DOM port', async (t) => {
  let safeMode = false;
  const calls: string[] = [];
  const dom: PluginDomPort = {
    isBrowserSafeMode: () => safeMode,
    appendStyleLink: (pluginId, href) => {
      calls.push(`append:${pluginId}:${href}`);
    },
    removeStyleLinks: (pluginId) => {
      calls.push(`remove:${pluginId}`);
    },
  };
  t.after(() => disposePluginClient('p_style', dom));

  const api = {
    list: async () => ({ plugins: [], safeMode: false }),
    pluginBootstrap: async (opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse> => ({
      plugins: [
        {
          id: 'p_style',
          layer: 'user',
          priority: 100,
          loadOrder: 0,
          rev: '7',
          stylesUrl: '/p.css',
        },
      ],
      safeMode: opts?.safeMode === true,
    }),
    disable: async () => {
      throw new Error('unused');
    },
  };
  const sdkFactory = () => {
    throw new Error('no clientUrl means no sdk construction');
  };

  assert.equal(isBrowserSafeMode(dom), false);
  const results = await bootstrapPlugins({ client: api, sdkFactory, dom });
  assert.deepEqual(results, [{ id: 'p_style', ok: true }]);
  assert.deepEqual(calls, ['remove:p_style', 'append:p_style:/p.css?rev=7']);

  calls.length = 0;
  disposePluginClient('p_style', dom);
  assert.deepEqual(calls, ['remove:p_style']);

  safeMode = true;
  assert.equal(isBrowserSafeMode(dom), true);
  const filtered = await bootstrapPlugins({ client: api, sdkFactory, dom });
  assert.deepEqual(filtered, [], 'dom safe mode filters non-builtin plugins');
});

test('viewport helpers are SSR-safe and delegate to responsive breakpoint thresholds', (t) => {
  assert.equal(WIDE_VIEWPORT_WIDTH, 900);
  assert.equal(SIDEBAR_WIDE_INSPECTOR_MIN_WIDTH, 1200);

  assert.equal(isWideViewport(), false);
  assert.equal(canShowSidebarAndWideInspector(), false);
  assert.equal(isDesktopViewportWidth(), false);

  const originalWindow = globalThis.window;
  t.after(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  (globalThis as { window: unknown }).window = { innerWidth: 720 };
  assert.equal(isDesktopViewportWidth(), false);
  assert.equal(isWideViewport(), false);
  assert.equal(canShowSidebarAndWideInspector(), false);

  (globalThis as { window: unknown }).window = { innerWidth: 1023 };
  assert.equal(isDesktopViewportWidth(), false);
  assert.equal(isWideViewport(), true);
  assert.equal(canShowSidebarAndWideInspector(), false);

  (globalThis as { window: unknown }).window = { innerWidth: 900 };
  assert.equal(isDesktopViewportWidth(), false);
  assert.equal(isWideViewport(), true);
  assert.equal(canShowSidebarAndWideInspector(), false);

  (globalThis as { window: unknown }).window = { innerWidth: 1199 };
  assert.equal(canShowSidebarAndWideInspector(), false);

  (globalThis as { window: unknown }).window = { innerWidth: 1200 };
  assert.equal(isDesktopViewportWidth(), true);
  assert.equal(canShowSidebarAndWideInspector(), true);
});

test('DisplaySessionProvider enriches DisplayTarget context.session when omitted', () => {
  const seenSessions: Array<string | undefined> = [];
  const adapter = createDisplayAdapter([
    {
      id: 'test:session-context',
      pluginId: 'test',
      priority: 100,
      domains: ['tool.change'],
      kinds: ['ask_user'],
      translate(input) {
        seenSessions.push(input.context.session?.id);
        return {
          id: input.id,
          sourcePluginId: 'test',
          body: { type: 'text', text: input.context.session?.id ?? 'none' },
        };
      },
    },
  ]);
  const session = {
    id: 'ses_display_1',
    adapterId: 'pi',
    nativeId: null,
    cwd: '/workspace/demo',
    state: 'idle',
    createdAt: 1,
    updatedAt: 1,
  } as Session;

  const html = renderToStaticMarkup(
    createElement(
      DisplayAdapterProvider,
      { adapter },
      createElement(
        DisplaySessionProvider,
        { session },
        createElement(DisplayTarget, {
          input: {
            id: 'tool:1',
            domain: 'tool.change',
            kind: 'ask_user',
            surface: 'transcript',
            payload: {},
            context: { compact: false },
          },
        }),
      ),
    ),
  );

  assert.deepEqual(seenSessions, ['ses_display_1']);
  assert.ok(html.includes('ses_display_1'));
});

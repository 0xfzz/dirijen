import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createClientPluginSdk,
  createMemoryStorage,
  dispatchKeybindingEvent,
  getActionsForLocation,
  getDefaultClientRuntime,
  getHostStore,
  hydratePluginSettings,
  provideScopedCapability,
  setActiveScope,
  TextBufferCapabilityToken,
  updateHostStoreState,
} from '../src/client/index.ts';
import { renderWithPluginSdk, usePluginSdk } from '../src/client/plugins/react-context.ts';
import { buildPlugin, lintPluginUi } from '../src/dev/index.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';
import { createExtensionPoint, hasGrantedCapability, type StreamItem } from '../src/index.ts';
import { createServerHookPipeline, executeHookedOperation } from '../src/server/index.ts';

test('ExtensionPoint supports priority overrides, when isolation, and restore-on-dispose', () => {
  const point = createExtensionPoint<{ readonly title: string }, { readonly active: boolean }>({
    id: 'test.panel',
    capability: 'ui:contribute',
    dedupeById: true,
    sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  });

  const disposeBuiltin = point.contribute({
    id: 'overview',
    pluginId: 'host',
    layer: 'builtin',
    priority: 0,
    order: 10,
    spec: { title: 'Built-in Overview' },
  });

  assert.equal(point.resolved({ active: true })[0]?.spec.title, 'Built-in Overview');

  const disposePlugin = point.contribute({
    id: 'overview',
    pluginId: 'custom-plugin',
    layer: 'user',
    priority: 10,
    order: 10,
    spec: { title: 'Plugin Overview' },
  });

  assert.equal(point.resolved({ active: true }).length, 1);
  assert.equal(point.resolved({ active: true })[0]?.spec.title, 'Plugin Overview');

  const errors: string[] = [];
  const disposeFaulty = point.contribute({
    id: 'broken',
    pluginId: 'faulty-plugin',
    when: () => {
      throw new Error('boom');
    },
    spec: { title: 'Broken' },
  });
  const visible = point.resolved({ active: true }, (ev) => errors.push(`${ev.pluginId}:${ev.error.message}`));
  assert.equal(visible.length, 1);
  assert.deepEqual(errors, ['faulty-plugin:boom']);

  disposeFaulty();
  disposePlugin();
  assert.equal(point.resolved({ active: true })[0]?.spec.title, 'Built-in Overview');
  disposeBuiltin();
});

test('ScopeTree targets only matching or focused pane buffer instead of broadcasting globally', () => {
  const sdk = createClientPluginSdk({
    displayAdapter: createDisplayAdapter([]),
    pluginId: 'multi-pane-tester',
    capabilities: ['ui:contribute', 'commands:register'],
  });

  const calls: string[] = [];
  const disposePane1 = provideScopedCapability(
    TextBufferCapabilityToken,
    { workspaceId: 'ws1', sessionId: 'sess-1', surface: 'composer' },
    {
      getSnapshot: () => ({ text: '', selectionStart: 0, selectionEnd: 0 }),
      replace: (text) => calls.push(`sess-1:replace:${text}`),
      insertAtCursor: () => {},
      append: (text) => calls.push(`sess-1:append:${text}`),
      submit: () => calls.push('sess-1:submit'),
      focus: () => calls.push('sess-1:focus'),
    },
  );
  const disposePane2 = provideScopedCapability(
    TextBufferCapabilityToken,
    { workspaceId: 'ws1', sessionId: 'sess-2', surface: 'composer' },
    {
      getSnapshot: () => ({ text: '', selectionStart: 0, selectionEnd: 0 }),
      replace: (text) => calls.push(`sess-2:replace:${text}`),
      insertAtCursor: () => {},
      append: (text) => calls.push(`sess-2:append:${text}`),
      submit: () => calls.push('sess-2:submit'),
      focus: () => calls.push('sess-2:focus'),
    },
  );

  try {
    // Explicit scope targets ONLY pane 2.
    const okExplicit = sdk.composer.loadPrompt('target pane 2', {
      mode: 'replace',
      scope: { sessionId: 'sess-2' },
    });
    assert.equal(okExplicit, true);
    assert.deepEqual(calls, ['sess-2:replace:target pane 2', 'sess-2:focus']);

    // Active focus targets ONLY pane 1 when scope is omitted.
    calls.length = 0;
    setActiveScope({ sessionId: 'sess-1', workspaceId: 'ws1', surface: 'composer' });
    const okFocused = sdk.composer.loadPrompt('focused pane 1', { mode: 'append' });
    assert.equal(okFocused, true);
    assert.deepEqual(calls, ['sess-1:append:focused pane 1', 'sess-1:focus']);
  } finally {
    disposePane1();
    disposePane2();
    sdk.disposeAll();
  }
});

test('CommandBus, interceptors, KeybindingRegistry, and ActionContribution enforce capabilities & scope', async () => {
  getDefaultClientRuntime().hostStore.reset();
  updateHostStoreState({ serverCwd: '/workspace' });
  setActiveScope({ workspaceId: 'ws-a', sessionId: 's-1', surface: 'thread' });

  const sdk = createClientPluginSdk({
    displayAdapter: createDisplayAdapter([]),
    pluginId: 'cmd-plugin',
    capabilities: ['commands:register', 'ui:contribute'],
  });

  const trace: string[] = [];
  sdk.commands.register({
    id: 'cmd-plugin.greet',
    title: 'Greet',
    handler: (ctx) => {
      trace.push(`run:${ctx.scope.sessionId}:${String(ctx.args)}:${ctx.state.serverCwd}`);
      return 'greeted';
    },
  });

  sdk.commands.intercept('cmd-plugin.greet', async (ctx, next) => {
    trace.push('intercept:before');
    const out = await next({ ...ctx, args: `${String(ctx.args)}!` });
    trace.push('intercept:after');
    return out;
  });

  sdk.keybindings.register({
    commandId: 'cmd-plugin.greet',
    key: 'mod+shift+g',
    args: 'shortcut',
    allowInInput: false,
  });

  sdk.actions.contribute({
    location: 'session.item.menu',
    commandId: 'cmd-plugin.greet',
    label: 'Greet Session',
    when: (scope, state) => scope.sessionId === 's-1' && state.serverCwd === '/workspace',
  });

  const result = await sdk.commands.execute('cmd-plugin.greet', 'hello');
  assert.equal(result, 'greeted');
  assert.deepEqual(trace, ['intercept:before', 'run:s-1:hello!:/workspace', 'intercept:after']);

  // Input-guarded shortcut is ignored inside TEXTAREA, fires outside.
  const blocked = dispatchKeybindingEvent({
    key: 'G',
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    target: { tagName: 'TEXTAREA' } as unknown as EventTarget,
  });
  assert.equal(blocked, false);

  const triggered = dispatchKeybindingEvent({
    key: 'G',
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    target: null,
  });
  assert.equal(triggered, true);

  const menuActions = getActionsForLocation(
    'session.item.menu',
    { sessionId: 's-1' },
    getHostStore().getState(),
  );
  assert.equal(menuActions.length, 1);
  assert.equal(menuActions[0]?.spec.label, 'Greet Session');

  // Cancellation short-circuit via interceptor.
  sdk.commands.intercept('cmd-plugin.greet', async () => 'cancelled', { priority: 10 });
  assert.equal(await sdk.commands.execute('cmd-plugin.greet', 'blocked'), 'cancelled');

  sdk.disposeAll();
});

function PluginSdkProbe() {
  const injected = usePluginSdk();
  return createElement('span', null, injected.pluginId);
}

test('renderWithPluginSdk injects ambient SDK context without module globals', () => {
  const sdk = createClientPluginSdk({
    displayAdapter: createDisplayAdapter([]),
    pluginId: 'ctx-plugin',
  });
  const html = renderToStaticMarkup(renderWithPluginSdk(sdk, createElement(PluginSdkProbe)));
  assert.equal(html, '<span>ctx-plugin</span>');
  sdk.disposeAll();
});

test('sdk.settings and sdk.storage hydrate, mutate local & KV scopes, and react to SSE', async () => {
  const listeners = new Set<(item: StreamItem) => void>();
  const kvStore = new Map<string, unknown>();

  const sdk = createClientPluginSdk({
    displayAdapter: createDisplayAdapter([]),
    pluginId: 'kv-plugin',
    capabilities: ['storage:kv'],
    events: {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    client: {
      call: (async (method: string, path: string, body?: unknown) => {
        if (method === 'PUT' && path.includes('/kv')) {
          const b = body as { scope?: string; key: string; value: unknown };
          kvStore.set(`${b.scope ?? 'global'}:${b.key}`, b.value);
          return { scope: b.scope ?? 'global', key: b.key, value: b.value };
        }
        if (method === 'GET' && path.includes('/kv')) {
          const url = new URL(`http://host${path}`);
          const scope = url.searchParams.get('scope') ?? 'global';
          const key = url.searchParams.get('key') ?? '';
          return { scope, key, value: kvStore.get(`${scope}:${key}`) };
        }
        if (method === 'DELETE' && path.includes('/kv')) {
          const url = new URL(`http://host${path}`);
          const scope = url.searchParams.get('scope') ?? 'global';
          const key = url.searchParams.get('key') ?? '';
          return { deleted: kvStore.delete(`${scope}:${key}`) };
        }
        return {};
      }) as never,
      openSseStream: (() => ({ close: () => {} })) as never,
    },
  });

  hydratePluginSettings('kv-plugin', { greeting: 'hi' });
  assert.deepEqual(sdk.settings.get(), { greeting: 'hi' });

  for (const l of listeners) {
    l({
      stream: 'plugin',
      seq: 1,
      at: Date.now(),
      sessionId: null,
      pluginId: 'kv-plugin',
      event: { type: 'plugin.settingsUpdated', data: { greeting: 'updated' } },
    });
  }
  assert.deepEqual(sdk.settings.get(), { greeting: 'updated' });

  // Global KV write -> read -> SSE sync.
  await sdk.storage.set('macros', ['one', 'two'], 'global');
  assert.deepEqual(kvStore.get('global:macros'), ['one', 'two']);

  for (const l of listeners) {
    l({
      stream: 'plugin',
      seq: 2,
      at: Date.now(),
      sessionId: null,
      pluginId: 'kv-plugin',
      event: { type: 'plugin.kv.updated', data: { scope: 'global', key: 'macros', value: ['three'] } },
    });
  }
  assert.deepEqual(sdk.storage.getSync('macros', 'global'), ['three']);

  await sdk.storage.set('localPref', 42, 'local');
  assert.equal(await sdk.storage.get('localPref', 'local'), 42);
  await sdk.storage.delete('localPref', 'local');
  assert.equal(await sdk.storage.get('localPref', 'local'), undefined);

  const mem = createMemoryStorage();
  assert.equal(mem.getItem('missing'), null);
  sdk.disposeAll();
});

test('buildPlugin compiles standalone Tailwind utilities cleanly without src/styles.css and lintPluginUi skips prose hex', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-standalone-tw-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(
    join(dir, 'src/client.tsx'),
    `
import { Badge } from '@dirijen/web-sdk/ui';
export function CardView() {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-card p-3">
      <Badge>Info #abc123 prose color is safe</Badge>
      <svg data-slot="custom-graphic" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>
    </div>
  );
}
`,
  );

  const lint = lintPluginUi({ root: dir });
  assert.equal(lint.ok, true, JSON.stringify(lint.violations));

  const res = await buildPlugin({ root: dir });
  assert.equal(res.ok, true, res.error);
  assert.ok(res.files.includes('client.js'));
  assert.ok(res.files.includes('styles.css'), 'standalone Tailwind utilities emit dist/styles.css');

  const css = await readFile(join(dir, 'dist/styles.css'), 'utf8');
  assert.match(css, /^@layer dirijen-plugins \{/);
  assert.ok(css.includes('.flex{display:flex}'));
  assert.ok(css.includes('.bg-card{background-color:var(--card)}'));
});

test('hasGrantedCapability aliases domain grants and executeHookedOperation handles transforms/veto', async () => {
  assert.equal(hasGrantedCapability(['ui:contribute'], 'ui:slots'), true);
  assert.equal(hasGrantedCapability(['ui:contribute'], 'ui:pages'), true);
  assert.equal(hasGrantedCapability(['ui:contribute'], 'composer:providers'), true);
  assert.equal(hasGrantedCapability(['ui:contribute'], 'display:translate'), true);
  assert.equal(hasGrantedCapability(['ui:contribute'], 'wire:override'), false);

  const hooks = createServerHookPipeline();
  hooks.use('session.beforeCreate', async (payload: { body: Record<string, unknown> }, next) =>
    next({ body: { ...payload.body, tag: 'enriched' } }),
  );

  const res = await executeHookedOperation({
    hooks,
    beforeHook: 'session.beforeCreate',
    afterHook: 'session.afterCreate',
    input: { body: { title: 'hi' } },
    run: async (resolved) => ({
      result: resolved.body,
      afterPayload: { session: resolved.body },
    }),
  });
  assert.deepEqual(res.session, { title: 'hi', tag: 'enriched' });

  hooks.use('session.beforeCreate', async () => ({ cancel: true, reason: 'policy veto' }), { priority: 50 });
  await assert.rejects(
    () =>
      executeHookedOperation({
        hooks,
        beforeHook: 'session.beforeCreate',
        afterHook: 'session.afterCreate',
        input: { body: { title: 'hi' } },
        run: async () => ({ result: null, afterPayload: { session: {} } }),
      }),
    /policy veto/,
  );
});

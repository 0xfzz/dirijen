import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applySessionFilters,
  applySessionSorts,
  type ClientPluginSdk,
  type ComposerPromptDispatch,
  createClientPluginSdk,
  getRegisteredInspectorPanels,
  getRegisteredPaneTemplates,
  runComposerInterceptors,
  subscribeComposerPromptDispatch,
  subscribeInspectorPanels,
  subscribePaneTemplates,
  subscribeSessionExtensions,
} from '../src/client/index.ts';
import { buildPlugin, lintPluginUi } from '../src/dev/index.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';
import type { DiscoveredPlugin, Session } from '../src/index.ts';
import {
  assertPluginCapability,
  createServerHookPipeline,
  PluginLifecycleManager,
  resolvePluginOrder,
} from '../src/server/index.ts';
import {
  getComponentOverrides,
  getSlotItems,
  subscribePluginUiRuntime,
} from '../src/ui/runtime/plugin-runtime-registry.ts';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');

function makeSession(id: string, title: string, updatedAt: number): Session {
  return {
    id,
    adapterId: 'demo',
    cwd: '/tmp/ws',
    state: 'idle',
    title,
    createdAt: updatedAt - 10,
    updatedAt,
    archived: false,
  } as Session;
}

test('buildPlugin rewrites bare react and @dirijen/web-sdk imports to __DIRIJEN_HOST__ and wraps styles', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-build-plugin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(
    join(dir, 'src/client.tsx'),
    `
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { Badge, Button } from '@dirijen/web-sdk/ui';
import { useState } from 'react';

export function Widget() {
  const [n] = useState(1);
  return <Button><Badge>{n}</Badge></Button>;
}

export function activate(sdk: ClientPluginSdk) {
  return sdk.ui.slot('composer.actions.right', {
    id: 'test:widget',
    render: () => <Widget />,
  });
}
`,
  );
  await writeFile(
    join(dir, 'src/server.ts'),
    `
import type { PluginServerContext } from '@dirijen/web-sdk/server';
export function onStart(_ctx: PluginServerContext) {}
`,
  );
  await writeFile(join(dir, 'src/styles.css'), '.test-widget { display: inline-flex; }\n');

  const result = await buildPlugin({ root: dir });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.files, ['server.js', 'client.js', 'styles.css']);

  const clientJs = await readFile(join(dir, 'dist/client.js'), 'utf8');
  assert.ok(clientJs.includes('__DIRIJEN_HOST__'), 'client bundle resolves host module registry');
  assert.ok(
    !/from\s+['"](?:react|@dirijen\/web-sdk)/.test(clientJs),
    'no bare imports remain in browser bundle',
  );

  const css = await readFile(join(dir, 'dist/styles.css'), 'utf8');
  assert.match(css, /^@layer dirijen-plugins \{/);
});

test('lintPluginUi passes on template & synthetic plugins, and rejects raw elements and colors', async (t) => {
  const templateLint = lintPluginUi({ root: join(REPO_ROOT, 'packages/web-sdk/template') });
  assert.equal(templateLint.ok, true, JSON.stringify(templateLint.violations));

  const goodDir = await mkdtemp(join(tmpdir(), 'dirijen-good-plugin-'));
  t.after(() => rm(goodDir, { recursive: true, force: true }));
  await mkdir(join(goodDir, 'src'), { recursive: true });
  await writeFile(
    join(goodDir, 'src/client.tsx'),
    `
import { Badge } from '@dirijen/web-sdk/ui';

export function GoodView() {
  return <Badge>ok</Badge>;
}
`,
  );
  const goodLint = lintPluginUi({ root: goodDir });
  assert.equal(goodLint.ok, true, JSON.stringify(goodLint.violations));

  const badDir = await mkdtemp(join(tmpdir(), 'dirijen-bad-plugin-'));
  t.after(() => rm(badDir, { recursive: true, force: true }));
  await mkdir(join(badDir, 'src'), { recursive: true });
  await writeFile(
    join(badDir, 'src/client.tsx'),
    `
export function BadView() {
  return <button style={{ color: '#ff0000' }}><svg /></button>;
}
`,
  );

  const badLint = lintPluginUi({ root: badDir });
  assert.equal(badLint.ok, false);
  const rules = new Set(badLint.violations.map((v) => v.rule));
  assert.ok(rules.has('shadcn/no-raw-primitive'));
  assert.ok(rules.has('shadcn/no-raw-svg-icon'));
  assert.ok(rules.has('shadcn/no-hardcoded-color'));
});

test('createClientPluginSdk tracks reactive UI, DisplayTranslator sdk arg, interceptors, and session extensions', async () => {
  const adapter = createDisplayAdapter();
  let adapterTicks = 0;
  const unsubAdapter = adapter.subscribe(() => {
    adapterTicks += 1;
  });
  let uiTicks = 0;
  const unsubUi = subscribePluginUiRuntime(() => {
    uiTicks += 1;
  });
  let extTicks = 0;
  const unsubExt = subscribeSessionExtensions(() => {
    extTicks += 1;
  });

  const sdk = createClientPluginSdk({ displayAdapter: adapter, pluginId: 'ext-a' });
  let seenPluginId: string | undefined;

  sdk.display.registerTranslator({
    id: 'ext-a:t',
    pluginId: 'ext-a',
    domains: ['plugin.custom'],
    translate: (input, _next, injectedSdk) => {
      seenPluginId = (injectedSdk as { pluginId?: string } | undefined)?.pluginId;
      return { id: input.id, sourcePluginId: 'ext-a', body: { type: 'text', text: 'ok' } };
    },
  });

  const unit = adapter.translate({
    id: 'u1',
    domain: 'plugin.custom',
    kind: 'card',
    surface: 'transcript',
    payload: null,
    context: { compact: false },
  });
  assert.equal(unit?.sourcePluginId, 'ext-a');
  assert.equal(seenPluginId, 'ext-a');
  assert.equal(adapterTicks, 1);

  sdk.ui.wrap('thread.pane', ({ Original, ...p }) => Original(p));
  sdk.ui.slot('composer.actions.right', { render: () => 'badge' });
  assert.equal(getComponentOverrides('thread.pane').length, 1);
  assert.equal(getSlotItems('composer.actions.right', null).length, 1);
  assert.equal(uiTicks, 2);

  sdk.composer.interceptSubmit(async (draft, next) => next({ ...draft, text: `${draft.text}!` }), {
    priority: 10,
  });
  const submitted: string[] = [];
  const proceeded = await runComposerInterceptors({ text: 'hello' }, async (finalDraft) => {
    submitted.push(finalDraft.text);
  });
  assert.equal(proceeded, true);
  assert.deepEqual(submitted, ['hello!']);

  const cancelDispose = sdk.composer.interceptSubmit(async () => undefined, { priority: 50 });
  const cancelled = await runComposerInterceptors({ text: 'blocked' }, async (finalDraft) => {
    submitted.push(finalDraft.text);
  });
  assert.equal(cancelled, false);
  assert.deepEqual(submitted, ['hello!']);
  cancelDispose();

  const dispatchedPrompts: ComposerPromptDispatch[] = [];
  const unsubPromptDispatch = subscribeComposerPromptDispatch((req) => dispatchedPrompts.push(req));
  assert.equal(sdk.composer.loadPrompt('Continue', { mode: 'send', onBusy: 'queue' }), true);
  assert.deepEqual(dispatchedPrompts, [{ text: 'Continue', mode: 'send', onBusy: 'queue' }]);
  const restrictedSdk = createClientPluginSdk({
    displayAdapter: adapter,
    pluginId: 'no-composer-cap',
    capabilities: ['ui:slots'],
  });
  assert.equal(restrictedSdk.composer.loadPrompt('Blocked'), false);
  assert.equal(dispatchedPrompts.length, 1);
  unsubPromptDispatch();

  sdk.sessions.extendFilter((s) => s.title !== 'hidden');
  sdk.sessions.extendSort((a, b) => a.title!.localeCompare(b.title!));
  assert.equal(extTicks, 2);
  const s1 = makeSession('s1', 'zeta', 1);
  const s2 = makeSession('s2', 'hidden', 2);
  const s3 = makeSession('s3', 'alpha', 3);
  const out = applySessionSorts(applySessionFilters([s1, s2, s3]));
  assert.deepEqual(
    out.map((s) => s.id),
    ['s3', 's1'],
  );

  let paneTicks = 0;
  const unsubPanes = subscribePaneTemplates(() => {
    paneTicks += 1;
  });
  sdk.panes?.registerTemplate({
    id: 'plugin-ext-a:stack-2',
    label: 'Custom Stack',
    shortLabel: 'Stack',
    slotCount: 2,
    preview: { cols: 1, rows: 2, cells: [{}, {}] },
    layout: {
      type: 'split',
      id: 'plugin-stack',
      orientation: 'vertical',
      children: [
        { type: 'slot', id: 'slot-0', slotIndex: 0 },
        { type: 'slot', id: 'slot-1', slotIndex: 1 },
      ],
    },
  });
  assert.equal(paneTicks, 1);
  assert.equal(getRegisteredPaneTemplates().length, 1);

  let panelTicks = 0;
  const unsubPanels = subscribeInspectorPanels(() => {
    panelTicks += 1;
  });
  sdk.ui.panel({
    id: 'plugin-ext-a:panel',
    title: 'Custom Panel',
    description: 'Plugin right panel',
    renderIcon: () => null,
    renderBody: () => 'panel',
  });
  assert.equal(panelTicks, 1);
  assert.equal(getRegisteredInspectorPanels().length, 1);

  // Host-injected ports: api/events exist only when the host provides them and
  // every subscription the plugin opens is closed by disposeAll().
  let eventsClosed = 0;
  let streamsClosed = 0;
  const portsSdk = createClientPluginSdk({
    displayAdapter: adapter,
    pluginId: 'ext-ports',
    client: {
      call: (async () => ({ ok: true })) as unknown as NonNullable<ClientPluginSdk['api']>['call'],
      openSseStream: (() => ({
        close: () => {
          streamsClosed += 1;
        },
        lastSeq: 0,
        closed: false,
      })) as unknown as NonNullable<ClientPluginSdk['api']>['openSseStream'],
    },
    events: {
      subscribe: () => () => {
        eventsClosed += 1;
      },
    },
  });
  assert.deepEqual(
    await portsSdk.api?.call('GET', '/api/plugins/x/state'),
    { ok: true },
    'call result passes through',
  );
  assert.equal(typeof portsSdk.events?.subscribe(() => {}), 'function');
  portsSdk.api?.openSseStream({ buildUrl: () => '/stream', cursorOf: () => 0 });
  portsSdk.disposeAll();
  assert.equal(eventsClosed, 1);
  assert.equal(streamsClosed, 1);
  assert.equal(
    createClientPluginSdk({ displayAdapter: adapter }).api,
    undefined,
    'no wire client, no api port',
  );

  sdk.disposeAll();
  assert.equal(getComponentOverrides('thread.pane').length, 0);
  assert.equal(getSlotItems('composer.actions.right', null).length, 0);
  assert.equal(getRegisteredPaneTemplates().length, 0);
  assert.equal(getRegisteredInspectorPanels().length, 0);
  assert.equal(adapter.translators.length, 0);

  unsubAdapter();
  unsubUi();
  unsubExt();
  unsubPanes();
  unsubPanels();
});

test('PluginLifecycleManager enforces enable() requires/safeMode/apiVersion and capability checks', async () => {
  const discovered: DiscoveredPlugin[] = [
    {
      manifest: { id: 'dep-a', displayName: 'Dep A', apiVersion: '^1.0.0', layer: 'user', priority: 10 },
      layer: 'user',
      root: '/tmp/dep-a',
      source: 'user',
    },
    {
      manifest: {
        id: 'needs-a',
        displayName: 'Needs A',
        apiVersion: '^1.0.0',
        layer: 'user',
        priority: 20,
        requires: ['dep-a'],
      },
      layer: 'user',
      root: '/tmp/needs-a',
      source: 'user',
    },
  ];
  const resolution = resolvePluginOrder(discovered);
  const stateMap = new Map();
  const store = {
    load: (id: string) => stateMap.get(id) ?? null,
    save: (rec: { id: string }) => {
      stateMap.set(rec.id, rec);
    },
    list: () => [...stateMap.values()],
    remove: (id: string) => {
      stateMap.delete(id);
    },
  };
  const manager = new PluginLifecycleManager(resolution.order, {
    store,
    hostApiVersion: '1.0.0',
    context: {
      dirijen: {} as never,
      clientState: {} as never,
      auth: {} as never,
      logBuffer: { push: () => {} },
      db: { db: {} as never, dbPath: null, owned: false },
      scopedDb: {
        pluginId: 'test',
        migrate: () => {},
        get: () => undefined,
        set: () => {},
        delete: () => {},
        settings: () => ({}),
        saveSettings: () => {},
      },
      wire: {} as never,
      hooks: createServerHookPipeline(),
      harness: { providers: [] },
      services: { files: {}, git: {}, transcriptMarkdown: { toMarkdown: () => '' } },
    },
  });

  await manager.boot();
  await manager.disable('dep-a');
  await manager.disable('needs-a');

  await assert.rejects(
    () => manager.enable('needs-a'),
    (err: { code?: string }) => err.code === 'INVALID_STATE',
    'enable() must reject when a required plugin is disabled',
  );

  await manager.enable('dep-a');
  const activated = await manager.enable('needs-a');
  assert.equal(activated.status, 'active');

  assert.throws(
    () => assertPluginCapability('needs-a', ['display:translate'], 'wire:override', 'shadow routes'),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'CAPABILITY_DENIED',
  );
});

test('PluginLifecycleManager.disable() leaves state untouched when the transition is illegal', async () => {
  const resolution = resolvePluginOrder([
    {
      manifest: { id: 'pending', displayName: 'Pending', apiVersion: '^1.0.0', layer: 'user' },
      layer: 'user',
      root: '/tmp/pending',
      source: 'user',
    },
  ]);
  const saved: unknown[] = [];
  const manager = new PluginLifecycleManager(resolution.order, {
    store: {
      load: () => undefined,
      save: (record) => {
        saved.push(record);
      },
      remove: () => {},
    },
    hostApiVersion: '1.0.0',
    context: { scopedDb: { settings: () => ({}), saveSettings() {} } } as never,
  });
  const before = manager.get('pending');
  assert.equal(before.status, 'discovered');
  assert.equal(before.enabled, true);

  await assert.rejects(
    () => manager.disable('pending'),
    (err: { code?: string; status?: number }) => err.code === 'INVALID_STATE' && err.status === 409,
  );

  const after = manager.get('pending');
  assert.equal(after.status, 'discovered');
  assert.equal(after.enabled, true);
  assert.equal(saved.length, 0);
});

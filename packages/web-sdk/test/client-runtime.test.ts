import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement as h, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  type ClientRuntime,
  createBrowserStorage,
  createClientPluginSdk,
  createClientRuntime,
  createMemoryStorage,
  createPluginSettingsAccess,
  createPluginStorageAccess,
  defineCapability,
  getDefaultClientRuntime,
  getHostStore,
  registerCommand,
  updateHostStoreState,
} from '../src/client/index.ts';
import {
  ClientRuntimeProvider,
  ClientRuntimeProvider as ProviderFromReactEntry,
  useClientRuntime,
  useOptionalClientRuntime,
  useProvideScopedCapability,
  useClientRuntime as useRuntimeFromReactEntry,
  useScopedCapability,
} from '../src/client/plugins/react-context.ts';
import { createExtensionPointRegistry } from '../src/shared/extension-registry.ts';
import { DisplayRenderer, LiveAppear, Overridable, ScopeProvider, Slot } from '../src/ui/index.ts';

const ALL_CAPS = [
  'display:translate',
  'ui:slots',
  'ui:override',
  'ui:pages',
  'ui:contribute',
  'composer:providers',
  'theme:register',
  'commands:register',
  'storage:kv',
  'wire:routes',
  'events:publish',
] as const;

function freshRuntime(options: Parameters<typeof createClientRuntime>[0] = {}): ClientRuntime {
  return createClientRuntime({ storage: createMemoryStorage(), ...options });
}

function OptionalRuntimeProbe() {
  const runtime = useClientRuntime();
  const optional = useOptionalClientRuntime();
  return h(
    'span',
    {
      'data-optional': String(optional !== null),
      'data-default': String(runtime === getDefaultClientRuntime()),
    },
    'probe',
  );
}

function RuntimeProbe({ label, token }: { readonly label: string; readonly token: CapabilityToken<string> }) {
  const runtime = useClientRuntime();
  const optional = useOptionalClientRuntime();
  useProvideScopedCapability(token, label, { surface: 'probe' });
  return h(
    'div',
    { 'data-label': label, 'data-has-optional': String(optional !== null) },
    `${runtime.scopes.active().workspaceId ?? ''}:${label}`,
  );
}

function ProbeWithScopedRead({ token }: { readonly token: CapabilityToken<string> }) {
  const runtime = useClientRuntime();
  const cap = useScopedCapability(token, { surface: 'probe' });
  return h('span', { 'data-cap': cap ?? 'none' }, runtime.scopes.active().workspaceId ?? '');
}

function ThrowingWhenSlot() {
  return h(Slot, { id: 'runtime-error-slot' });
}

test('client runtime: two instances isolate every slice in one process', async () => {
  const a = freshRuntime({ clock: () => 1_000 });
  const b = freshRuntime({ clock: () => 2_000 });
  try {
    assert.notEqual(a.hostStore, b.hostStore);
    assert.notEqual(a.scopes, b.scopes);
    assert.notEqual(a.extensions.points.overlayPage, b.extensions.points.overlayPage);
    assert.notEqual(a.extensions.points.command, b.extensions.points.command);
    assert.notEqual(a.ui, b.ui);
    assert.notEqual(a.theme, b.theme);
    assert.notEqual(a.composer, b.composer);
    assert.notEqual(a.motion, b.motion);
    assert.notEqual(a.storage, b.storage);

    // hostStore
    let aHostTicks = 0;
    let bHostTicks = 0;
    a.hostStore.subscribe(() => {
      aHostTicks += 1;
    });
    b.hostStore.subscribe(() => {
      bHostTicks += 1;
    });
    a.hostStore.update({ serverCwd: '/a', loading: true });
    assert.equal(a.hostStore.getState().serverCwd, '/a');
    assert.equal(a.hostStore.getState().loading, true);
    assert.equal(b.hostStore.getState().serverCwd, '');
    assert.equal(b.hostStore.getState().loading, false);
    assert.equal(aHostTicks, 1);
    assert.equal(bHostTicks, 0);

    // scopes + full-field mutation + capability isolation
    const token = defineCapability<string>('runtime.isolation');
    let scopeATicks = 0;
    let scopeBTicks = 0;
    a.scopes.subscribe(() => {
      scopeATicks += 1;
    });
    b.scopes.subscribe(() => {
      scopeBTicks += 1;
    });
    a.scopes.provide(token, { workspaceId: 'wa', sessionId: 's1' }, 'A');
    a.scopes.setActive({ workspaceId: 'wa', sessionId: 's1' });
    assert.equal(a.scopes.resolve(token), 'A');
    assert.equal(b.scopes.resolve(token), undefined);
    const versionB = b.scopes.getSnapshot();
    const fields = [
      { scopeId: 'x' },
      { workspaceId: 'w2' },
      { paneId: 'p2' },
      { paneSlotIndex: 2 },
      { sessionId: 's2' },
      { runId: 'r2' },
      { participantId: 'part2' },
      { channelSlug: 'chan2' },
      { surface: 'composer' },
      { targetId: 't2' },
      { meta: { k: 1 } },
    ];
    for (const field of fields) {
      const before = a.scopes.getSnapshot();
      a.scopes.setActive(field);
      assert.equal(a.scopes.getSnapshot(), before + 1);
    }
    assert.equal(scopeATicks, fields.length + 2);
    assert.equal(scopeBTicks, 0);
    assert.equal(b.scopes.getSnapshot(), versionB);
    assert.deepEqual(b.scopes.active(), {});

    // grants/settings/storage via runtime + SDK
    a.capabilities.set('isolated-plugin', ['commands:register']);
    assert.equal(a.capabilities.get('isolated-plugin')?.has('commands:register'), true);
    assert.equal(b.capabilities.get('isolated-plugin'), undefined);
    a.settings.hydrate('isolated-plugin', { greeting: 'A' });
    assert.deepEqual(a.settings.getValue('isolated-plugin'), { greeting: 'A' });
    assert.deepEqual(b.settings.getValue('isolated-plugin'), {});
    const settingsA = createPluginSettingsAccess({
      pluginId: 'isolated-plugin',
      settings: a.settings,
      registerDisposer: () => {},
    });
    const settingsB = createPluginSettingsAccess({
      pluginId: 'isolated-plugin',
      settings: b.settings,
      registerDisposer: () => {},
    });
    assert.deepEqual(settingsA.get(), { greeting: 'A' });
    assert.deepEqual(settingsB.get(), {});
    a.storage.setItem('key', 'A');
    assert.equal(b.storage.getItem('key'), null);
    const storageA = createPluginStorageAccess({
      pluginId: 'isolated-plugin',
      allowedRemote: () => true,
      localStorage: a.storage,
      registerDisposer: () => {},
    });
    const storageB = createPluginStorageAccess({
      pluginId: 'isolated-plugin',
      allowedRemote: () => true,
      localStorage: b.storage,
      registerDisposer: () => {},
    });
    await storageA.set('kv', 'A', 'local');
    assert.equal(storageA.getSync('kv', 'local'), 'A');
    assert.equal(storageB.getSync('kv', 'local'), undefined);

    // extension points / actions / commands
    assert.equal(a.extensions.points.command.descriptor.id, 'app.command');
    assert.equal(b.extensions.points.command.descriptor.id, 'app.command');
    const sdkA = createClientPluginSdk({
      runtime: a,
      pluginId: 'isolated-plugin',
      capabilities: ALL_CAPS,
    });
    const sdkB = createClientPluginSdk({
      runtime: b,
      pluginId: 'isolated-plugin',
      capabilities: ALL_CAPS,
    });
    const disposeCommand = sdkA.commands.register({
      id: 'iso.cmd',
      title: 'Isolated',
      handler: () => 'A',
    });
    assert.equal(a.commands.get('iso.cmd')?.title, 'Isolated');
    assert.equal(b.commands.get('iso.cmd'), undefined);
    assert.equal(await sdkA.commands.execute('iso.cmd'), 'A');
    assert.equal(await sdkB.commands.execute('iso.cmd'), undefined);
    sdkA.actions.contribute({ id: 'iso.action', location: 'toolbar', commandId: 'iso.cmd' });
    assert.equal(a.actions.list('toolbar', {}, a.hostStore.getState()).length, 1);
    assert.equal(b.actions.list('toolbar', {}, b.hostStore.getState()).length, 0);
    sdkA.pages.register({ id: 'iso.page', path: 'iso', render: () => null });
    assert.ok(a.extensions.points.overlayPage.find('iso.page'));
    assert.equal(b.extensions.points.overlayPage.find('iso.page'), undefined);
    try {
      const missing = sdkB.extensions.contribute('ui.page', {
        id: 'iso.page-copy',
        spec: { id: 'iso.page-copy', path: 'copy', render: () => null },
      });
      missing();
    } catch {
      assert.fail('contribute on existing runtime point should not throw');
    }
    assert.equal(a.extensions.points.overlayPage.find('iso.page-copy'), undefined);

    // change extractors + session extensions
    const disposeExtractor = a.changeExtractors.register({ id: 'iso.ext', extract: () => [] });
    assert.ok(a.changeExtractors.list().some((entry) => entry.id === 'iso.ext'));
    assert.equal(
      b.changeExtractors.list().some((entry) => entry.id === 'iso.ext'),
      false,
    );
    disposeExtractor();
    const disposeFilter = a.sessionExtensions.registerFilter({
      id: 'iso.filter',
      pluginId: 'p',
      filter: () => true,
    });
    assert.equal(a.sessionExtensions.filters().length, 1);
    assert.equal(b.sessionExtensions.filters().length, 0);
    disposeFilter();

    // theme CSS layers + unique auto ids
    const disposeThemeA = a.theme.registerTheme({ id: 'iso.theme', name: 'A', css: '.a{}' });
    const disposeThemeB = b.theme.registerTheme({ id: 'iso.theme', name: 'B', css: '.b{}' });
    assert.ok(a.theme.getInjectedCssLayers().has('theme:iso.theme'));
    assert.ok(b.theme.getInjectedCssLayers().has('theme:iso.theme'));
    const autoA = a.theme.injectCssLayer('.auto-a{}');
    const autoA2 = a.theme.injectCssLayer('.auto-a2{}');
    const autoB = b.theme.injectCssLayer('.auto-b{}');
    const keysA = [...a.theme.getInjectedCssLayers().keys()];
    const keysB = [...b.theme.getInjectedCssLayers().keys()];
    const autoKeysA = keysA.filter((key) => key.startsWith('layer'));
    const autoKeysB = keysB.filter((key) => key.startsWith('layer'));
    assert.equal(autoKeysA.length, 2);
    assert.equal(autoKeysB.length, 1);
    assert.equal(new Set(autoKeysA).size, 2);
    assert.notEqual(autoKeysA[0], autoKeysA[1]);
    autoA();
    autoA2();
    autoB();
    disposeThemeA();
    assert.equal(a.theme.getInjectedCssLayers().has('theme:iso.theme'), false);
    assert.equal(b.theme.getInjectedCssLayers().get('theme:iso.theme'), '@layer dirijen-plugins {\n.b{}\n}');
    disposeThemeB();

    // UI override/slot registry
    const unregisterA = a.ui.registerComponentOverride({
      id: 'iso.override',
      targetId: 'target',
      mode: 'replace',
      priority: 1,
      pluginId: 'p',
      component: () => 'A',
    });
    a.ui.registerSlotItem({
      id: 'iso.slot',
      slotId: 'slot',
      order: 1,
      pluginId: 'p',
      render: () => 'slot-a',
    });
    assert.equal(a.ui.getComponentOverrides('target').length, 1);
    assert.equal(b.ui.getComponentOverrides('target').length, 0);
    assert.equal(a.ui.getSlotItems('slot', undefined).length, 1);
    assert.equal(b.ui.getSlotItems('slot', undefined).length, 0);
    unregisterA();

    // display enhancers + error handlers
    const displayErrorsA: string[] = [];
    const displayErrorsB: string[] = [];
    a.errors.setHandlers({ onPluginError: (event) => displayErrorsA.push(event.error.message) });
    b.errors.setHandlers({ onPluginError: (event) => displayErrorsB.push(event.error.message) });
    a.display.setEnhancers({ renderMarkdown: () => h('em', null, 'enhanced') });
    assert.ok(a.display.getEnhancers().renderMarkdown);
    assert.equal(b.display.getEnhancers().renderMarkdown, undefined);
    a.display.reportError({ error: new Error('display-a') });
    assert.deepEqual(displayErrorsA, ['display-a']);
    assert.deepEqual(displayErrorsB, []);
    a.errors.report({ pluginId: 'p', error: new Error('err-a') });
    assert.deepEqual(displayErrorsA, ['display-a', 'err-a']);
    assert.deepEqual(displayErrorsB, []);

    // composer queue + prompt dispatch
    const queuedId = a.composer.enqueue({
      blob: new Blob(['a']),
      fileName: 'a.txt',
      buildContext: () => 'a',
    });
    assert.match(queuedId, /^composer-artifact-/);
    assert.equal(a.composer.count(), 1);
    assert.equal(b.composer.count(), 0);
    const dispatchedA: string[] = [];
    const dispatchedB: string[] = [];
    const unsubPromptA = a.composer.subscribePromptDispatch((request) => dispatchedA.push(request.text));
    assert.equal(a.composer.dispatchPrompt({ text: 'hello', mode: 'replace' }), true);
    assert.equal(b.composer.dispatchPrompt({ text: 'hello', mode: 'replace' }), false);
    const unsubPromptB = b.composer.subscribePromptDispatch((request) => dispatchedB.push(request.text));
    assert.equal(a.composer.dispatchPrompt({ text: 'again', mode: 'append' }), true);
    assert.deepEqual(dispatchedA, ['hello', 'again']);
    assert.deepEqual(dispatchedB, []);
    unsubPromptA();
    unsubPromptB();

    // motion seen keys
    a.motion.markSeen('a-key');
    assert.equal(a.motion.hasSeen('a-key'), true);
    assert.equal(b.motion.hasSeen('a-key'), false);
    assert.equal(a.motion.seenCount(), 1);
    assert.equal(b.motion.seenCount(), 0);

    // dispose A clears only A and leaves B intact
    const bTheme = b.theme.getRegisteredThemes();
    a.dispose();
    assert.equal(a.extensions.points.command.resolved().length, 0);
    assert.equal(a.extensions.points.overlayPage.resolved().length, 0);
    assert.equal(a.ui.getComponentOverrides('target').length, 0);
    assert.equal(a.ui.getSlotItems('slot', undefined).length, 0);
    assert.equal(a.theme.getInjectedCssLayers().size, 0);
    assert.equal(a.composer.count(), 0);
    assert.equal(a.motion.hasSeen('a-key'), false);
    assert.equal(a.errors.getErrorHandler(), null);
    assert.equal(a.scopes.active().sessionId, undefined);
    a.dispose();
    disposeCommand();
    sdkA.disposeAll();
    sdkB.disposeAll();
    assert.equal(b.commands.get('iso.cmd'), undefined);
    assert.deepEqual(b.theme.getRegisteredThemes(), bTheme);
    assert.equal(b.extensions.points.command.descriptor.id, 'app.command');
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('client runtime: extension registry collision policy is deterministic and catalogs isolate', () => {
  const descriptor = { id: 'test.runtime.point', dedupeById: true } as const;
  const registry = createExtensionPointRegistry({ onCollision: 'error' });
  const first = registry.create<{ v: number }>(descriptor);
  assert.equal(registry.get(descriptor.id), first);
  assert.throws(
    () => registry.create<{ v: number }>(descriptor),
    /Extension point "test.runtime.point" is already registered/,
  );
  assert.equal(registry.get(descriptor.id), first);

  const replaceRegistry = createExtensionPointRegistry({ onCollision: 'replace' });
  const replacedOld = replaceRegistry.create<{ v: number }>(descriptor);
  const replacedNew = replaceRegistry.create<{ v: number }>(descriptor);
  assert.notEqual(replacedNew, replacedOld);
  assert.equal(replaceRegistry.get(descriptor.id), replacedNew);
  assert.equal(replacedOld.getSnapshot(), 1);

  const otherRegistry = createExtensionPointRegistry({ onCollision: 'error' });
  const other = otherRegistry.create<{ v: number }>(descriptor);
  assert.notEqual(other, first);
  assert.equal(first.resolved().length, 0);
  assert.equal(other.resolved().length, 0);

  // Two runtimes create the same canonical point ids independently.
  const runtimeA = freshRuntime();
  const runtimeB = freshRuntime();
  runtimeA.extensions.points.command.contribute({
    id: 'x',
    pluginId: 'p',
    spec: { id: 'x', title: 'X', handler: () => 1 },
  });
  assert.equal(runtimeA.extensions.points.command.resolved().length, 1);
  assert.equal(runtimeB.extensions.points.command.resolved().length, 0);
  runtimeA.dispose();
  runtimeB.dispose();
  registry.dispose();
  replaceRegistry.dispose();
  otherRegistry.dispose();
});

test('client runtime: narrow SDK role ports exclude unrelated methods and capabilities deny privileged calls', async () => {
  const calls: string[] = [];
  const fakeClient = {
    sessions: () => undefined,
    workspaces: () => undefined,
    panes: () => undefined,
    prompt: async (id: string) => {
      calls.push(`prompt:${id}`);
      return { ok: true };
    },
    createWorkspace: async () => {
      calls.push('createWorkspace');
      return { ok: true };
    },
    attachmentUrl: (path: string) => `/a/${path}`,
    call: async (method: string, path: string) => {
      calls.push(`call:${method}:${path}`);
      return { ok: true };
    },
    openSseStream: () => ({ close: () => {}, lastSeq: 0, closed: false }),
    unrelatedSecret: () => 'secret',
  };
  const runtime = freshRuntime();
  const sdk = createClientPluginSdk({
    runtime,
    client: fakeClient as never,
    pluginId: 'ports',
    capabilities: ALL_CAPS,
  });
  try {
    const slices = sdk.client;
    assert.ok(slices);
    assert.equal(Object.isFrozen(slices), true);
    assert.equal(typeof slices.sessions.sessions, 'function');
    assert.equal(typeof slices.sessions.prompt, 'function');
    assert.equal(typeof slices.workspaces.workspaces, 'function');
    assert.equal(typeof slices.workspaces.createWorkspace, 'function');
    assert.equal(typeof slices.panes.panes, 'function');
    assert.equal(typeof slices.attachments.attachmentUrl, 'function');
    assert.equal((slices.sessions as Record<string, unknown>)['call'], undefined);
    assert.equal((slices.sessions as Record<string, unknown>)['createWorkspace'], undefined);
    assert.equal((slices.sessions as Record<string, unknown>)['unrelatedSecret'], undefined);
    assert.equal((slices.workspaces as Record<string, unknown>)['prompt'], undefined);
    assert.equal((slices.workspaces as Record<string, unknown>)['call'], undefined);
    assert.equal((slices.attachments as Record<string, unknown>)['prompt'], undefined);
    assert.equal((slices.attachments as Record<string, unknown>)['unrelatedSecret'], undefined);
    await (slices.sessions.prompt as (id: string) => Promise<unknown>)('s1');
    await (slices.workspaces.createWorkspace as () => Promise<unknown>)();
    assert.deepEqual(calls, ['prompt:s1', 'createWorkspace']);
    assert.equal(typeof sdk.api?.call, 'function');
    await sdk.api?.call('GET', '/api/x');
    assert.ok(calls.includes('call:GET:/api/x'));

    const denied = createClientPluginSdk({
      runtime,
      pluginId: 'denied',
      capabilities: [],
    });
    const withheld = denied.commands.register({
      id: 'denied.cmd',
      title: 'Denied',
      handler: () => null,
    });
    assert.equal(denied.actions.contribute({ location: 'toolbar', commandId: 'denied.cmd' }), withheld);
    assert.equal(denied.theme.registerTheme({ id: 'denied.theme', name: 'Denied' }), withheld);
    assert.equal(denied.theme.injectCssLayer('.x{}'), withheld);
    assert.equal(
      denied.extensions.contribute('ui.page', {
        id: 'denied.page',
        spec: { id: 'denied.page', path: 'denied', render: () => null },
      }),
      withheld,
    );
    assert.equal(runtime.commands.get('denied.cmd'), undefined);
    assert.equal(runtime.extensions.points.overlayPage.find('denied.page'), undefined);
    await assert.rejects(
      () =>
        denied.composer.attachArtifact({
          blob: new Blob(['x']),
          fileName: 'x.txt',
          buildContext: () => '',
        }),
      /composer:providers/,
    );
  } finally {
    sdk.disposeAll();
    runtime.dispose();
  }
});

test('client runtime: SSR renders with separate providers are isolated and motion seen keys do not leak', () => {
  const a = freshRuntime();
  const b = freshRuntime();
  try {
    a.ui.registerComponentOverride({
      id: 'ssr.override',
      targetId: 'ssr.box',
      mode: 'replace',
      priority: 1,
      pluginId: 'p',
      component: () => h('strong', null, 'override-A'),
    });
    a.ui.registerSlotItem({
      id: 'ssr.slot',
      slotId: 'ssr.slot',
      order: 1,
      pluginId: 'p',
      render: () => h('i', null, 'slot-A'),
    });
    a.display.setEnhancers({
      renderMarkdown: (content) => h('em', null, content),
    });
    const unit = {
      id: 'u1',
      domain: 'tool' as const,
      kind: 'unit',
      sourcePluginId: 'p',
      body: { type: 'markdown' as const, content: 'hello' },
    };

    const renderTree = (runtime: ClientRuntime, node: ReactNode) =>
      renderToStaticMarkup(h(ClientRuntimeProvider, { runtime }, node));

    const overridableA = renderTree(
      a,
      h(Overridable, { id: 'ssr.box', fallback: () => h('span', null, 'fallback') }),
    );
    const overridableB = renderTree(
      b,
      h(Overridable, { id: 'ssr.box', fallback: () => h('span', null, 'fallback') }),
    );
    assert.match(overridableA, /override-A/);
    assert.doesNotMatch(overridableA, /fallback/);
    assert.match(overridableB, /fallback/);
    assert.doesNotMatch(overridableB, /override-A/);

    const slotA = renderTree(a, h(Slot, { id: 'ssr.slot' }));
    const slotB = renderTree(b, h(Slot, { id: 'ssr.slot' }));
    assert.match(slotA, /slot-A/);
    assert.equal(slotB, '');

    const displayA = renderTree(a, h(DisplayRenderer, { unit }));
    const displayB = renderTree(b, h(DisplayRenderer, { unit }));
    assert.match(displayA, /<em>hello<\/em>/);
    assert.doesNotMatch(displayB, /<em>/);
    assert.match(displayB, /hello/);
    const unprovided = renderToStaticMarkup(h(OptionalRuntimeProbe));
    assert.match(unprovided, /data-optional="false"/);
    assert.match(unprovided, /data-default="true"/);
    const provided = renderTree(a, h(OptionalRuntimeProbe));
    assert.match(provided, /data-optional="true"/);
    assert.match(provided, /data-default="false"/);

    const liveA = renderTree(
      a,
      h(LiveAppear, { live: true, appearKey: 'ssr-live-key' }, h('span', null, 'live-A')),
    );
    const liveB = renderTree(
      b,
      h(LiveAppear, { live: true, appearKey: 'ssr-live-key' }, h('span', null, 'live-B')),
    );
    assert.match(liveA, /ui-live-enter/);
    assert.match(liveB, /ui-live-enter/);
    // Seen keys are claimed per runtime: rendering in A never suppresses B.
    assert.equal(a.motion.hasSeen('ssr-live-key'), true);
    assert.equal(b.motion.hasSeen('ssr-live-key'), true);
    const replayA = renderTree(
      a,
      h(LiveAppear, { live: true, appearKey: 'ssr-live-key' }, h('span', null, 'replay-A')),
    );
    assert.doesNotMatch(replayA, /ui-live-enter/);

    const streamA = renderTree(
      a,
      h(
        LiveAppear,
        { live: true, variant: 'stream', appearKey: 'ssr-stream-key' },
        h('span', null, 'stream-A'),
      ),
    );
    assert.match(streamA, /ui-stream-enter/);
    assert.match(streamA, /data-appear-variant="stream"/);
    const streamReplayA = renderTree(
      a,
      h(
        LiveAppear,
        { live: true, variant: 'stream', appearKey: 'ssr-stream-key' },
        h('span', null, 'stream-replay-A'),
      ),
    );
    assert.doesNotMatch(streamReplayA, /ui-stream-enter/);

    // Rendering without a provider uses the default runtime, but a fresh
    // provider runtime remains independent.
    const legacyKey = `ssr-legacy-${Date.now()}`;
    const liveLegacy = renderToStaticMarkup(
      h(LiveAppear, { live: true, appearKey: legacyKey }, h('span', null, 'legacy')),
    );
    assert.match(liveLegacy, /ui-live-enter/);
    assert.equal(getDefaultClientRuntime().motion.hasSeen(legacyKey), true);
    const independent = freshRuntime();
    try {
      const independentHtml = renderTree(
        independent,
        h(LiveAppear, { live: true, appearKey: legacyKey }, h('span', null, 'independent')),
      );
      assert.match(independentHtml, /ui-live-enter/);
    } finally {
      independent.dispose();
    }
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('client runtime: react context hooks and two providers/roots stay isolated in DOM', async () => {
  const keys = [
    'window',
    'document',
    'HTMLElement',
    'HTMLButtonElement',
    'Element',
    'Node',
    'Event',
    'PointerEvent',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of keys) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1000, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    HTMLButtonElement: win.HTMLButtonElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    PointerEvent: win.PointerEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const a = freshRuntime();
  const b = freshRuntime();
  const runtimeErrorsA: string[] = [];
  const runtimeErrorsB: string[] = [];
  a.errors.setHandlers({ onPluginError: (event) => runtimeErrorsA.push(event.error.message) });
  b.errors.setHandlers({ onPluginError: (event) => runtimeErrorsB.push(event.error.message) });
  try {
    assert.equal(ProviderFromReactEntry, ClientRuntimeProvider);
    assert.equal(useRuntimeFromReactEntry, useClientRuntime);
    a.scopes.setActive({ workspaceId: 'wa' });
    b.scopes.setActive({ workspaceId: 'wb' });
    const probeToken = defineCapability<string>('probe');

    a.ui.registerSlotItem({
      id: 'throwing-when',
      slotId: 'runtime-error-slot',
      order: 1,
      pluginId: 'p',
      when: () => {
        throw new Error('when-a');
      },
      render: () => null,
    });
    b.ui.registerSlotItem({
      id: 'throwing-when',
      slotId: 'runtime-error-slot',
      order: 1,
      pluginId: 'p',
      when: () => {
        throw new Error('when-b');
      },
      render: () => null,
    });

    const hostA = win.document.createElement('div');
    const hostB = win.document.createElement('div');
    win.document.body.appendChild(hostA as never);
    win.document.body.appendChild(hostB as never);
    const rootA = createRoot(hostA as unknown as Parameters<typeof createRoot>[0]);
    const rootB = createRoot(hostB as unknown as Parameters<typeof createRoot>[0]);
    await act(async () => {
      rootA.render(
        h(
          ClientRuntimeProvider,
          { runtime: a },
          h(
            ScopeProvider,
            { value: { workspaceId: 'wa-scope' }, trackFocus: true },
            h('button', { type: 'button', 'data-a': 'true' }, 'A'),
            h(RuntimeProbe, { label: 'A', token: probeToken }),
            h(ProbeWithScopedRead, { token: probeToken }),
            h(ThrowingWhenSlot),
          ),
        ),
      );
      rootB.render(
        h(
          ClientRuntimeProvider,
          { runtime: b },
          h(
            ScopeProvider,
            { value: { workspaceId: 'wb-scope' }, trackFocus: true },
            h('button', { type: 'button', 'data-b': 'true' }, 'B'),
            h(RuntimeProbe, { label: 'B', token: probeToken }),
            h(ProbeWithScopedRead, { token: probeToken }),
            h(ThrowingWhenSlot),
          ),
        ),
      );
    });
    assert.match(hostA.innerHTML, /data-has-optional="true"/);
    assert.match(hostB.innerHTML, /data-has-optional="true"/);
    assert.match(hostA.innerHTML, /wa:A/);
    assert.match(hostB.innerHTML, /wb:B/);
    assert.match(hostA.innerHTML, /data-cap="A"/);
    assert.match(hostB.innerHTML, /data-cap="B"/);
    assert.deepEqual(runtimeErrorsA, ['when-a']);
    assert.deepEqual(runtimeErrorsB, ['when-b']);

    const buttonA = hostA.querySelector('button') as unknown as HTMLElement;
    await act(async () => {
      buttonA.dispatchEvent(new win.Event('pointerdown', { bubbles: true }) as never);
    });
    assert.equal(a.scopes.active().workspaceId, 'wa-scope');
    assert.equal(b.scopes.active().workspaceId, 'wb');

    a.theme.registerTheme({ id: 'shared-dom-theme', name: 'A', css: '.a{}' });
    b.theme.registerTheme({ id: 'shared-dom-theme', name: 'B', css: '.b{}' });
    const styles = () => [
      ...win.document.head.querySelectorAll('style[data-dirijen-layer="theme:shared-dom-theme"]'),
    ];
    assert.equal(styles().length, 2);
    a.dispose();
    assert.equal(styles().length, 1);
    assert.match(styles()[0]?.textContent ?? '', /\.b\{\}/);
    assert.equal(b.theme.getInjectedCssLayers().has('theme:shared-dom-theme'), true);

    await act(async () => {
      rootA.unmount();
      rootB.unmount();
    });
    hostA.remove();
    hostB.remove();
  } finally {
    a.dispose();
    b.dispose();
    await win.close();
    for (const key of keys) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
});

test('client runtime: legacy wrappers keep operating on the default runtime during migration', () => {
  const defaultRuntime = getDefaultClientRuntime();
  const dispose = registerCommand({
    id: 'legacy.runtime.wrapper',
    title: 'Legacy wrapper',
    handler: () => 'legacy',
  });
  try {
    assert.equal(defaultRuntime.commands.get('legacy.runtime.wrapper')?.title, 'Legacy wrapper');
    assert.equal(getHostStore(), defaultRuntime.hostStore);
    updateHostStoreState({ serverCwd: '/legacy-runtime' });
    assert.equal(defaultRuntime.hostStore.getState().serverCwd, '/legacy-runtime');
    assert.equal(getHostStore().getState().serverCwd, '/legacy-runtime');
  } finally {
    dispose();
    defaultRuntime.hostStore.reset();
  }
  assert.equal(defaultRuntime.commands.get('legacy.runtime.wrapper'), undefined);
  assert.notEqual(createBrowserStorage(), createBrowserStorage());
});

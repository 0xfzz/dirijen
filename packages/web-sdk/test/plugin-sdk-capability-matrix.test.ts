import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type ClientPluginSdk,
  createClientPluginSdk,
  type PluginCapabilityDenial,
  SDK_FEATURE_CAPABILITIES,
  type SdkFeature,
} from '../src/client/plugins/context.ts';
import { type ClientRuntime, createClientRuntime } from '../src/client/plugins/runtime.ts';
import { defineCapability } from '../src/client/plugins/scope-tree.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';

const makeStream = () => ({ close: () => {}, lastSeq: 0, closed: false });

const exerciseFeature = async (
  feature: Exclude<SdkFeature, 'storage.remote'>,
  sdk: ClientPluginSdk,
  runtime: ClientRuntime,
  tag: string,
): Promise<boolean> => {
  const accepted = (dispose: unknown): boolean =>
    typeof dispose === 'function' && (sdk.diagnostics?.denials().length ?? 0) === 0;
  if (feature === 'display.registerTranslator') {
    return accepted(
      sdk.display.registerTranslator({
        id: `${tag}:translator`,
        pluginId: tag,
        domains: ['plugin.custom'],
        translate: () => null,
      } as never),
    );
  }
  if (feature === 'display.registerNodeRenderer') {
    const dispose = sdk.display.registerNodeRenderer(`${tag}:node`, () => null as never);
    return accepted(dispose) && runtime.display.nodeRenderers.has(`${tag}:node`);
  }
  if (feature === 'ui.registerComponentOverride') {
    return accepted(sdk.ui.wrap(`${tag}:target`, (() => null) as never));
  }
  if (feature === 'ui.registerSlotItem') {
    return accepted(sdk.ui.slot(`${tag}:slot`, { render: () => null }));
  }
  if (feature === 'ui.panel') {
    return accepted(
      sdk.ui.panel({
        id: `${tag}:panel`,
        title: 'Panel',
        description: '',
        renderIcon: () => null,
        renderBody: () => null,
      }),
    );
  }
  if (feature === 'actions.contribute') {
    return accepted(sdk.actions.contribute({ id: `${tag}:action`, location: 'toolbar' }));
  }
  if (feature === 'scopes.provide') {
    const token = defineCapability<string>(`${tag}.capability`);
    return accepted(sdk.scopes.provide(token, {}, 'value'));
  }
  if (feature === 'commands.register') {
    return accepted(sdk.commands.register({ id: `${tag}:cmd`, title: 'Cmd', handler: () => null }));
  }
  if (feature === 'commands.intercept') {
    return accepted(sdk.commands.intercept(`${tag}:cmd`, async (_ctx, next) => next()));
  }
  if (feature === 'keybindings.register') {
    return accepted(
      sdk.keybindings.register({ id: `${tag}:key`, commandId: `${tag}:cmd`, chord: 'Mod+K' } as never),
    );
  }
  if (feature === 'composer.interceptSubmit') {
    return accepted(sdk.composer.interceptSubmit(async (draft, next) => next(draft)));
  }
  if (feature === 'composer.loadPrompt') {
    sdk.composer.loadPrompt('hello');
    return (sdk.diagnostics?.denials().length ?? 0) === 0;
  }
  if (feature === 'composer.attachArtifact') {
    await sdk.composer.attachArtifact({ blob: new Blob(['x']), fileName: 'x.txt' });
    return (sdk.diagnostics?.denials().length ?? 0) === 0;
  }
  if (feature === 'composer.registerArtifactResolver') {
    return accepted(sdk.composer.registerArtifactResolver?.(`${tag}:kind`, () => null));
  }
  if (feature === 'thread.addEventFolder') {
    return accepted(sdk.thread.addEventFolder({ id: `${tag}:folder`, reduce: (state) => state }));
  }
  if (feature === 'sessions.extendFilter') {
    return accepted(sdk.sessions.extendFilter(() => true));
  }
  if (feature === 'sessions.extendSort') {
    return accepted(sdk.sessions.extendSort(() => 0));
  }
  if (feature === 'transcript.registerChangeExtractor') {
    return accepted(sdk.transcript.registerChangeExtractor({ id: `${tag}:extract`, extract: () => [] }));
  }
  if (feature === 'transcript.registerToolRenderer') {
    return accepted(
      sdk.transcript.registerToolRenderer({
        id: `${tag}:renderer`,
        mode: 'body',
        renderBody: () => null,
      }),
    );
  }
  if (feature === 'theme.registerTheme') {
    return accepted(sdk.theme.registerTheme({ id: `${tag}:theme`, name: 'Theme' }));
  }
  if (feature === 'theme.injectCssLayer') {
    return accepted(sdk.theme.injectCssLayer('.x{}', `${tag}:layer`));
  }
  if (feature === 'panes.registerTemplate') {
    return accepted(
      sdk.panes?.registerTemplate({
        id: `${tag}:pane`,
        label: 'Pane',
        shortLabel: 'Pane',
        slotCount: 1,
        preview: { cols: 1, rows: 1, cells: [{}] },
        layout: { type: 'slot', id: `${tag}:layout`, slotIndex: 0 },
      } as never) ?? null,
    );
  }
  if (feature === 'pages.register') {
    return accepted(sdk.pages.register({ id: `${tag}:page`, path: `${tag}/page`, render: () => null }));
  }
  if (feature === 'extensions.contribute') {
    const point = runtime.extensions.points.coordinationEventFormatter;
    return accepted(
      sdk.extensions.contribute(point, {
        id: `${tag}:formatter`,
        spec: { id: `${tag}:formatter`, category: 'state', match: () => false, title: () => 'x' },
      }),
    );
  }
  return false;
};

test('SDK capability matrix drives grant checks for every namespace feature', async () => {
  const features = Object.keys(SDK_FEATURE_CAPABILITIES).filter(
    (feature): feature is Exclude<SdkFeature, 'storage.remote'> => feature !== 'storage.remote',
  );
  assert.ok(features.includes('ui.registerComponentOverride'));
  assert.ok(features.includes('commands.register'));
  assert.ok(features.includes('extensions.contribute'));
  for (const feature of features) {
    const required = SDK_FEATURE_CAPABILITIES[feature];
    const grant = feature === 'extensions.contribute' ? 'ui:contribute' : required[0];
    assert.ok(grant !== undefined, `${feature} must declare a capability requirement`);
    const runtime = createClientRuntime();
    const denials: PluginCapabilityDenial[] = [];
    const sdk = createClientPluginSdk({
      runtime,
      displayAdapter: createDisplayAdapter(),
      pluginId: `granted-${feature}`,
      capabilities: feature === 'extensions.contribute' ? ['ui:contribute'] : [grant],
      onCapabilityDenied: (denial) => denials.push(denial),
    });
    try {
      const accepted = await exerciseFeature(feature, sdk, runtime, feature.replaceAll('.', '-'));
      assert.equal(accepted, true, `${feature} should be accepted with ${grant}`);
      assert.deepEqual(denials, [], `${feature} should not record denials when granted`);
      assert.deepEqual(sdk.diagnostics?.denials(), []);
    } finally {
      sdk.disposeAll();
      runtime.dispose();
    }
  }
});

test('capability denials share withheld no-op behavior and emit consistent diagnostics', async () => {
  const runtime = createClientRuntime();
  const reported: PluginCapabilityDenial[] = [];
  const denied = createClientPluginSdk({
    runtime,
    displayAdapter: createDisplayAdapter(),
    pluginId: 'denied-plugin',
    capabilities: [],
    onCapabilityDenied: (denial) => reported.push(denial),
  });
  const withheld = denied.commands.register({ id: 'x', title: 'X', handler: () => null });
  const cases: Array<readonly [string, () => unknown]> = [
    [
      'display.registerTranslator',
      () => denied.display.registerTranslator({ translate: () => null } as never),
    ],
    [
      'display.registerNodeRenderer',
      () => denied.display.registerNodeRenderer('denied:node', () => null as never),
    ],
    ['ui.registerComponentOverride', () => denied.ui.wrap('target', (() => null) as never)],
    ['ui.registerSlotItem', () => denied.ui.slot('slot', { render: () => null })],
    [
      'ui.panel',
      () =>
        denied.ui.panel({
          id: 'panel',
          title: 'Panel',
          description: '',
          renderIcon: () => null,
          renderBody: () => null,
        }),
    ],
    ['actions.contribute', () => denied.actions.contribute({ id: 'action', location: 'toolbar' })],
    ['scopes.provide', () => denied.scopes.provide(defineCapability('denied.cap'), {}, 'value')],
    ['commands.register', () => denied.commands.register({ id: 'c', title: 'C', handler: () => null })],
    ['commands.intercept', () => denied.commands.intercept('c', async (_ctx, next) => next())],
    [
      'keybindings.register',
      () => denied.keybindings.register({ id: 'k', commandId: 'c', chord: 'Mod+K' } as never),
    ],
    ['composer.interceptSubmit', () => denied.composer.interceptSubmit(async (draft, next) => next(draft))],
    ['thread.addEventFolder', () => denied.thread.addEventFolder((state) => state)],
    ['sessions.extendFilter', () => denied.sessions.extendFilter(() => true)],
    ['sessions.extendSort', () => denied.sessions.extendSort(() => 0)],
    [
      'transcript.registerChangeExtractor',
      () => denied.transcript.registerChangeExtractor({ id: 'e', extract: () => [] }),
    ],
    ['theme.registerTheme', () => denied.theme.registerTheme({ id: 't', name: 'T' })],
    ['theme.injectCssLayer', () => denied.theme.injectCssLayer('.x{}')],
    [
      'panes.registerTemplate',
      () =>
        denied.panes?.registerTemplate({
          id: 'p',
          label: 'P',
          shortLabel: 'P',
          slotCount: 1,
          preview: { cols: 1, rows: 1, cells: [{}] },
          layout: { type: 'slot', id: 'l', slotIndex: 0 },
        } as never),
    ],
    ['pages.register', () => denied.pages.register({ id: 'page', path: 'page', render: () => null })],
  ];
  for (const [feature, invoke] of cases) {
    const result = invoke();
    assert.equal(result, withheld, `${feature} should return the shared withheld no-op`);
  }
  assert.equal(denied.composer.loadPrompt('hello'), false);
  await assert.rejects(
    denied.composer.attachArtifact({ blob: new Blob(['x']), fileName: 'x.txt' }),
    /composer:providers/,
  );
  assert.equal(denied.extensions.contribute('missing.extension.point', { spec: {} } as never), withheld);
  assert.equal(denied.display.adapter.translators.length, 0);
  assert.equal(runtime.display.nodeRenderers.has('denied:node'), false);
  assert.equal(
    denied.commands.list().some((command) => command.id === 'x'),
    false,
  );

  const diagnostics = denied.diagnostics?.denials() ?? [];
  assert.deepEqual(reported, diagnostics);
  assert.equal(diagnostics.length, cases.length + 4);
  for (const [feature] of cases) {
    const denial = diagnostics.find((entry) => entry.feature === feature);
    assert.ok(denial, `missing denial diagnostic for ${feature}`);
    assert.equal(denial.pluginId, 'denied-plugin');
    assert.equal(denial.reason, 'missing_capability');
    assert.ok(denial.requiredCapabilities.length > 0);
  }
  const unknown = diagnostics.find((entry) => entry.reason === 'unknown_extension_point');
  assert.ok(unknown);
  assert.equal(unknown.feature, 'extensions.contribute');
  denied.disposeAll();
  runtime.dispose();
});

test('namespace factories preserve layer wiring, node renderers, and runtime isolation', () => {
  const runtimeA = createClientRuntime();
  const runtimeB = createClientRuntime();
  const adapterA = createDisplayAdapter();
  const adapterB = createDisplayAdapter();
  const sdkA = createClientPluginSdk({
    runtime: runtimeA,
    displayAdapter: adapterA,
    pluginId: 'plugin-a',
    layer: 'builtin',
    capabilities: ['display:translate', 'theme:register', 'ui:slots', 'commands:register'],
  });
  const sdkB = createClientPluginSdk({
    runtime: runtimeB,
    displayAdapter: adapterB,
    pluginId: 'plugin-a',
    layer: 'user',
    capabilities: ['display:translate', 'theme:register', 'ui:slots', 'commands:register'],
  });
  try {
    const disposeNodeA = sdkA.display.registerNodeRenderer('custom.node', () => null as never);
    assert.equal(runtimeA.display.nodeRenderers.resolve('custom.node')?.pluginId, 'plugin-a');
    assert.equal(runtimeB.display.nodeRenderers.has('custom.node'), false);
    disposeNodeA();
    assert.equal(runtimeA.display.nodeRenderers.has('custom.node'), false);

    sdkA.theme.injectCssLayer('.a{}', 'shared-layer');
    sdkA.commands.register({ id: 'shared.cmd', title: 'A', handler: () => 'a' });
    sdkA.extensions.contribute(runtimeA.extensions.points.coordinationEventFormatter, {
      id: 'shared.formatter',
      spec: { id: 'shared.formatter', category: 'state', match: () => false, title: () => 'x' },
    });
    assert.equal(runtimeA.theme.getInjectedCssLayers().has('shared-layer'), true);
    assert.equal(runtimeB.theme.getInjectedCssLayers().has('shared-layer'), false);
    assert.equal(runtimeA.commands.get('shared.cmd')?.title, 'A');
    assert.equal(runtimeB.commands.get('shared.cmd'), undefined);
    assert.equal(runtimeB.extensions.points.coordinationEventFormatter.find('shared.formatter'), undefined);

    sdkA.disposeAll();
    assert.equal(runtimeA.theme.getInjectedCssLayers().has('shared-layer'), false);
    assert.equal(runtimeA.commands.get('shared.cmd'), undefined);
    assert.equal(adapterA.translators.length, 0);
  } finally {
    sdkA.disposeAll();
    sdkB.disposeAll();
    runtimeA.dispose();
    runtimeB.dispose();
  }
});

test('storage remote capability gate routes through narrow PluginsApi ports', async () => {
  const calls: string[] = [];
  const plugins = {
    saveSettings: async () => ({}) as never,
    kvGet: async () => ({ scope: 'global' as const, key: 'k', value: 1 }),
    kvSet: async () => {
      calls.push('kvSet');
      return { scope: 'global' as const, key: 'k', value: 1 };
    },
    kvDelete: async () => ({ deleted: true }),
  };
  const runtime = createClientRuntime();
  const denied = createClientPluginSdk({
    runtime,
    pluginId: 'storage-denied',
    capabilities: [],
    client: {
      call: async () => undefined,
      openSseStream: () => makeStream(),
      ...plugins,
    } as never,
  });
  const wireRoutesOnly = createClientPluginSdk({
    runtime,
    pluginId: 'storage-wire-routes-only',
    capabilities: ['wire:routes'],
    client: {
      call: async () => undefined,
      openSseStream: () => makeStream(),
      ...plugins,
    } as never,
  });
  const allowed = createClientPluginSdk({
    runtime,
    pluginId: 'storage-allowed',
    capabilities: ['storage:kv'],
    client: {
      call: async () => undefined,
      openSseStream: () => makeStream(),
      ...plugins,
    } as never,
  });
  try {
    assert.deepEqual(SDK_FEATURE_CAPABILITIES['storage.remote'], ['storage:kv']);
    await denied.storage.set('k', 1, 'global');
    assert.deepEqual(calls, []);
    await wireRoutesOnly.storage.set('k', 1, 'global');
    assert.deepEqual(calls, []);
    await allowed.storage.set('k', 1, 'global');
    assert.deepEqual(calls, ['kvSet']);
  } finally {
    denied.disposeAll();
    wireRoutesOnly.disposeAll();
    allowed.disposeAll();
    runtime.dispose();
  }
});

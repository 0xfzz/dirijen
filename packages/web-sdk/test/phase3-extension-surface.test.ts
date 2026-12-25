import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createClientRuntime,
  createMemoryStorage,
  ExtensionPoints,
  promptReferenceExtensionPoint,
} from '../src/client/index.ts';
import { ClientRuntimeProvider } from '../src/client/plugins/react-context.ts';
import { PLUGIN_LAYER_RANK, PLUGIN_LAYERS } from '../src/plugins/manifest.ts';
import { LAYER_RANK, pluginLayerRank } from '../src/shared/extension-registry.ts';
import { Overridable, Slot } from '../src/ui/index.ts';

test('ExtensionPoints exposes promptReference in both legacy and runtime point maps', () => {
  assert.equal(ExtensionPoints.promptReference, promptReferenceExtensionPoint);
  const runtime = createClientRuntime({ storage: createMemoryStorage() });
  try {
    assert.equal(runtime.extensions.points.promptReference.descriptor.id, 'composer.promptReference');
    assert.ok(runtime.extensions.points.promptReference.descriptor.capability);
    const legacyKeys = Object.keys(ExtensionPoints).sort();
    const runtimeKeys = Object.keys(runtime.extensions.points).sort();
    assert.deepEqual(legacyKeys, runtimeKeys);
    const legacyRecord = ExtensionPoints as Record<string, { readonly descriptor: { readonly id: string } }>;
    const runtimeRecord = runtime.extensions.points as unknown as Record<
      string,
      { readonly descriptor: { readonly id: string } }
    >;
    for (const key of legacyKeys) {
      assert.equal(
        legacyRecord[key]?.descriptor.id,
        runtimeRecord[key]?.descriptor.id,
        `extension point ${key} descriptor id`,
      );
    }
  } finally {
    runtime.dispose();
  }
});

test('Slot renders a static or context-aware fallback only when empty', () => {
  const runtime = createClientRuntime({ storage: createMemoryStorage() });
  const render = (node: ReactNode): string =>
    renderToStaticMarkup(h(ClientRuntimeProvider, { runtime }, node));
  try {
    const staticFallback = render(
      h(Slot, { id: 'p3.fallback.static', fallback: h('span', null, 'empty-fallback') }),
    );
    assert.match(staticFallback, /data-slot-target="p3\.fallback\.static"/);
    assert.match(staticFallback, /empty-fallback/);

    const contextualFallback = render(
      h(Slot, {
        id: 'p3.fallback.context',
        context: { label: 'contextual' },
        fallback: (context: unknown) => h('em', null, (context as { readonly label: string }).label),
      }),
    );
    assert.match(contextualFallback, /contextual/);

    assert.equal(render(h(Slot, { id: 'p3.fallback.none' })), '');
    assert.equal(
      render(h(Slot, { id: 'p3.fallback.always', alwaysRender: true })),
      '<div data-slot-target="p3.fallback.always"></div>',
    );

    runtime.ui.registerSlotItem({
      id: 'p3.slot.item',
      slotId: 'p3.fallback.filled',
      order: 1,
      pluginId: 'p3-plugin',
      render: () => h('b', null, 'slotted-item'),
    });
    const filled = render(
      h(Slot, { id: 'p3.fallback.filled', fallback: h('span', null, 'unused-fallback') }),
    );
    assert.match(filled, /slotted-item/);
    assert.doesNotMatch(filled, /unused-fallback/);
  } finally {
    runtime.dispose();
  }
});

test('component overrides honor priority then layer rank, then plugin id', () => {
  const runtime = createClientRuntime({ storage: createMemoryStorage() });
  const render = (node: ReactNode): string =>
    renderToStaticMarkup(h(ClientRuntimeProvider, { runtime }, node));
  try {
    const builtinDispose = runtime.ui.registerComponentOverride({
      id: 'p3.builtin',
      targetId: 'p3.target',
      mode: 'replace',
      priority: 5,
      pluginId: 'aaa-builtin',
      layer: 'builtin',
      component: () => h('span', null, 'builtin-wins'),
    });
    const userDispose = runtime.ui.registerComponentOverride({
      id: 'p3.user',
      targetId: 'p3.target',
      mode: 'replace',
      priority: 5,
      pluginId: 'zzz-user',
      layer: 'user',
      component: () => h('span', null, 'user-wins'),
    });
    const lowDispose = runtime.ui.registerComponentOverride({
      id: 'p3.low',
      targetId: 'p3.target',
      mode: 'replace',
      priority: 1,
      pluginId: 'mmm-low',
      layer: 'override',
      component: () => h('span', null, 'low-wins'),
    });
    assert.deepEqual(
      runtime.ui.getComponentOverrides('p3.target').map((entry) => entry.id),
      ['p3.user', 'p3.builtin', 'p3.low'],
    );
    const markup = render(
      h(Overridable, {
        id: 'p3.target',
        fallback: () => h('span', null, 'host-fallback'),
      }),
    );
    assert.match(markup, /user-wins/);
    assert.doesNotMatch(markup, /builtin-wins|host-fallback/);

    builtinDispose();
    userDispose();
    lowDispose();
    assert.equal(runtime.ui.getComponentOverrides('p3.target').length, 0);
  } finally {
    runtime.dispose();
  }
});

test('shared layer vocabulary and rank table stay single-sourced', () => {
  assert.deepEqual([...PLUGIN_LAYERS], ['kernel', 'builtin', 'harness', 'user', 'override']);
  assert.equal(LAYER_RANK, PLUGIN_LAYER_RANK);
  assert.equal(PLUGIN_LAYER_RANK.kernel, 0);
  assert.equal(PLUGIN_LAYER_RANK.builtin, 1);
  assert.equal(PLUGIN_LAYER_RANK.harness, 2);
  assert.equal(PLUGIN_LAYER_RANK.user, 3);
  assert.equal(PLUGIN_LAYER_RANK.override, 4);
  assert.equal(pluginLayerRank('override'), PLUGIN_LAYER_RANK.override);
  assert.equal(pluginLayerRank('unknown-layer'), PLUGIN_LAYER_RANK.user);
});

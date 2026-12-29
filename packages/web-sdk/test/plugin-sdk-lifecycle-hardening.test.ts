import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClientPluginSdk } from '../src/client/plugins/context.ts';
import type { OverlayPageSpec } from '../src/client/plugins/extension-points-core.ts';
import { createClientRuntime } from '../src/client/plugins/runtime.ts';
import type { ExtensionPoint } from '../src/shared/extension-registry.ts';

test('R31 contribution objects bind to canonical points and cannot spoof capabilities', () => {
  const runtime = createClientRuntime();
  const sdk = createClientPluginSdk({ runtime, pluginId: 'forged', capabilities: [] });
  let forgedCalls = 0;
  const forged: ExtensionPoint<OverlayPageSpec> = {
    descriptor: { id: 'ui.page' },
    contribute: () => {
      forgedCalls += 1;
      return () => {};
    },
    list: () => [],
    resolved: () => [],
    find: () => undefined,
    subscribe: () => () => {},
    getSnapshot: () => 0,
    dispose: () => {},
  };
  const input = {
    id: 'forged-page',
    spec: { id: 'forged-page', path: '/forged', render: () => null },
  };
  sdk.extensions.contribute(forged, input);
  assert.equal(forgedCalls, 0);
  assert.equal(runtime.extensions.points.overlayPage.find('forged-page'), undefined);
  assert.equal(sdk.diagnostics?.denials()[0]?.reason, 'missing_capability');

  const allowed = createClientPluginSdk({
    runtime,
    pluginId: 'canonical',
    capabilities: ['ui:contribute'],
  });
  const dispose = allowed.extensions.contribute(runtime.extensions.points.overlayPage, input);
  assert.equal(runtime.extensions.points.overlayPage.find('forged-page')?.pluginId, 'canonical');
  dispose();
  allowed.disposeAll();
  sdk.disposeAll();
  runtime.dispose();
});

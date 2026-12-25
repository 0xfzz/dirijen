import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PluginLifecycleManager } from '../src/plugins/lifecycle.ts';
import {
  apiVersionMismatchMessage,
  assertPluginActivatable,
  isPluginRunning,
  missingRequirementMessage,
  safeModeExcludes,
} from '../src/plugins/lifecycle-types.ts';
import { validatePluginManifest } from '../src/plugins/manifest.ts';
import { resolvePluginOrder } from '../src/plugins/resolver.ts';
import { satisfiesSemverRange } from '../src/plugins/semver.ts';
import type { PluginServerContext } from '../src/server/context.ts';

test('host I/O capabilities validate in plugin manifests', () => {
  assert.deepEqual(
    validatePluginManifest({
      id: 'host-tools',
      displayName: 'Host Tools',
      apiVersion: '^2.0.0',
      capabilities: ['host:process', 'host:fs', 'host:net'],
    }),
    [],
  );
  assert.deepEqual(
    validatePluginManifest({
      id: 'bad-host',
      displayName: 'Bad Host',
      apiVersion: '*',
      capabilities: ['host:shell'],
    }),
    ['unknown capabilities: host:shell'],
  );
});

test('semver helper preserves partial, compound, union, and permissive invalid ranges', () => {
  assert.equal(satisfiesSemverRange('1.9.0', '^1.2.3'), true);
  assert.equal(satisfiesSemverRange('1.2.2', '^1.2.3'), false);
  assert.equal(satisfiesSemverRange('0.2.9', '^0.2.3'), true);
  assert.equal(satisfiesSemverRange('0.3.0', '^0.2.3'), false);
  assert.equal(satisfiesSemverRange('1.2.9', '~1.2.3'), true);
  assert.equal(satisfiesSemverRange('1.2.0', '~1'), true);
  assert.equal(satisfiesSemverRange('2.0.0', '~1'), false);
  assert.equal(satisfiesSemverRange('2.5.0', '>=1.0.0 || ^2.0.0'), true);
  assert.equal(satisfiesSemverRange('1.4.2', '1.x'), true);
  assert.equal(satisfiesSemverRange('1.3.0', '1.2.x'), false);
  assert.equal(satisfiesSemverRange('1.2.3', 'unparsed-range'), null);
});

test('shared activation guards and running predicate cover boot/enable paths', () => {
  assert.equal(isPluginRunning('active'), true);
  assert.equal(isPluginRunning('degraded'), true);
  assert.equal(isPluginRunning('initialized'), true);
  assert.equal(isPluginRunning('disabled'), false);
  assert.equal(isPluginRunning('error'), false);
  assert.equal(safeModeExcludes({ layer: 'builtin' }, true), false);
  assert.equal(safeModeExcludes({ layer: 'user' }, true), true);
  assert.equal(safeModeExcludes({ layer: 'user' }, false), false);

  const plugin = {
    id: 'needs',
    layer: 'user' as const,
    manifest: {
      id: 'needs',
      displayName: 'Needs',
      apiVersion: '^2.0.0',
      requires: ['core'],
    },
  };
  assert.equal(apiVersionMismatchMessage(plugin, '2.1.0'), null);
  assert.match(apiVersionMismatchMessage(plugin, '1.9.0') ?? '', /apiVersion/);
  assert.equal(
    missingRequirementMessage('needs', ['core'], (id) => (id === 'core' ? 'active' : undefined)),
    null,
  );
  assert.match(
    missingRequirementMessage('needs', ['core'], () => 'disabled') ?? '',
    /requires active plugin 'core'/,
  );
  assert.doesNotThrow(() =>
    assertPluginActivatable(plugin, {
      hostApiVersion: '2.0.0',
      statusOf: () => 'active',
      checkRequires: true,
    }),
  );
  assert.throws(
    () =>
      assertPluginActivatable(plugin, {
        safeMode: true,
        hostApiVersion: '2.0.0',
        statusOf: () => 'active',
        checkRequires: true,
      }),
    (error: { code?: string; status?: number }) => error.code === 'INVALID_STATE' && error.status === 409,
  );
  assert.throws(
    () =>
      assertPluginActivatable(plugin, {
        hostApiVersion: '2.0.0',
        statusOf: () => 'disabled',
        checkRequires: true,
      }),
    /requires active plugin 'core'/,
  );
});

test('lifecycle manager reuses one context instance per activation for load/start/stop', async () => {
  const resolution = resolvePluginOrder([
    {
      manifest: { id: 'ctx-plugin', displayName: 'Ctx Plugin', apiVersion: '^2.0.0' },
      layer: 'user',
      root: '/tmp/ctx-plugin',
      source: 'user',
    },
  ]);
  const store = {
    load: () => undefined,
    save: () => {},
    remove: () => {},
  };
  let loadCtx: PluginServerContext | undefined;
  let startCtx: PluginServerContext | undefined;
  let stopCtx: PluginServerContext | undefined;
  let activations = 0;
  const makeContext = (): PluginServerContext =>
    ({
      scopedDb: { settings: () => ({}), saveSettings: () => {} },
    }) as never;
  const manager = new PluginLifecycleManager(resolution.order, {
    store,
    hostApiVersion: '2.0.0',
    contextFor: () => makeContext(),
    loadServerModule: async () => {
      activations += 1;
      return {
        onLoad: (ctx) => {
          loadCtx = ctx;
        },
        onStart: (ctx) => {
          startCtx = ctx;
        },
        onStop: (ctx) => {
          stopCtx = ctx;
        },
      };
    },
  });

  await manager.boot();
  assert.ok(loadCtx && startCtx);
  assert.equal(loadCtx, startCtx, 'onLoad and onStart share the activation context');
  await manager.disable('ctx-plugin');
  assert.equal(stopCtx, startCtx, 'onStop receives the same activation context');
  const firstCtx = startCtx;

  await manager.enable('ctx-plugin');
  assert.notEqual(startCtx, firstCtx, 're-enable creates a fresh activation context');
  assert.notEqual(loadCtx, firstCtx);
  await manager.shutdown();
  assert.equal(stopCtx, startCtx);
  assert.equal(activations, 2);
});

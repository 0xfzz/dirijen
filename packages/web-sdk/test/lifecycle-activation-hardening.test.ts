import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PluginLifecycleManager } from '../src/plugins/lifecycle.ts';
import type { ResolvedPlugin } from '../src/plugins/resolver.ts';
import type { PluginServerContext } from '../src/server/context.ts';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function plugin(id: string): ResolvedPlugin {
  return {
    id,
    layer: 'user',
    layerRank: 3,
    priority: 0,
    root: `/tmp/${id}`,
    source: 'user',
    status: 'ok',
    manifest: { id, displayName: id, apiVersion: '*', capabilities: [] },
  };
}

function fixture(onStart: () => Promise<void>): {
  manager: PluginLifecycleManager;
  stopped: () => number;
  disposed: () => number;
  records: Map<string, unknown>;
} {
  let stopped = 0;
  let disposed = 0;
  const records = new Map<string, unknown>();
  const manager = new PluginLifecycleManager([plugin('test-plugin')], {
    store: {
      load: () => undefined,
      save: (record) => void records.set(record.id, record),
      remove: (id) => void records.delete(id),
    },
    context: { scopedDb: { settings: () => ({}) } } as PluginServerContext,
    loadServerModule: async () => ({
      onLoad() {
        manager.onDispose('test-plugin', () => {
          disposed += 1;
        });
      },
      onStart,
      onStop() {
        stopped += 1;
      },
    }),
  });
  return { manager, stopped: () => stopped, disposed: () => disposed, records };
}

test('disable during onStart stops and disposes the activation before becoming disabled', async () => {
  const entered = deferred();
  const ready = deferred();
  const { manager, stopped, disposed } = fixture(async () => {
    entered.resolve();
    await ready.promise;
  });
  const boot = manager.boot();
  await entered.promise;
  assert.equal(manager.get('test-plugin').status, 'starting');
  const disabling = manager.disable('test-plugin');
  assert.equal(manager.get('test-plugin').enabled, false);
  ready.resolve();
  assert.equal((await disabling).status, 'disabled');
  assert.equal((await boot)[0]?.status, 'disabled');
  assert.equal(stopped(), 1);
  assert.equal(disposed(), 1);
});

test('remove racing activation invalidates the attempt and removes every owned record', async () => {
  const entered = deferred();
  const ready = deferred();
  const { manager, stopped, disposed, records } = fixture(async () => {
    entered.resolve();
    await ready.promise;
  });
  const boot = manager.boot();
  await entered.promise;
  const removing = manager.remove('test-plugin');
  ready.resolve();
  await removing;
  await boot;
  assert.equal(stopped(), 1);
  assert.equal(disposed(), 1);
  assert.equal(records.has('test-plugin'), false);
  assert.throws(() => manager.get('test-plugin'));
});

test('removal queued before ordinary activation keeps the removed entry gone', async () => {
  const { manager, records } = fixture(async () => {});
  const boot = manager.boot();
  await manager.remove('test-plugin');
  await boot;
  assert.equal(records.has('test-plugin'), false);
  assert.deepEqual(manager.list(), []);
  assert.throws(() => manager.get('test-plugin'));
});

test('disable followed by enable serializes lifecycle commands without duplicate starts', async () => {
  const { manager, stopped } = fixture(async () => {});
  await manager.boot();
  await manager.disable('test-plugin');
  const enabling = manager.enable('test-plugin');
  await enabling;
  assert.equal(manager.get('test-plugin').status, 'active');
  await manager.shutdown();
  assert.equal(stopped(), 2);
  assert.equal(manager.get('test-plugin').status, 'disabled');
});

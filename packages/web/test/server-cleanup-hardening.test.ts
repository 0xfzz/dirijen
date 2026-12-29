import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentAdapter } from '@dirijen/protocol';
import { createHarnessOperationCoordinator } from '../src/server/harnesses/manager/operations.ts';
import { createPluginProviderRegistrar } from '../src/server/harnesses/manager/plugin-providers.ts';
import { defaultRecord, type HarnessEntry } from '../src/server/harnesses/manager/shared.ts';
import { createPluginHostPortActivation, createWebHostPorts } from '../src/server/plugins/host-ports.ts';

const makeAdapter = (id: string): AgentAdapter => ({ id }) as AgentAdapter;

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not reached before timeout');
}

test('provider disposal attempts every adapter and reports unregister and restore failures', async () => {
  const original: HarnessEntry = {
    id: 'first',
    source: 'builtin',
    origin: 'discovered',
    iconUrls: null,
    pluginMeta: null,
    record: defaultRecord('first'),
    adapter: null,
    probe: null,
  };
  const entries = new Map([['first', original]]);
  const unregistered: string[] = [];
  const cleanupLogs: string[] = [];
  const disposalTasks: Array<() => Promise<void>> = [];
  let entryCount = 0;
  const register = createPluginProviderRegistrar({
    operations: createHarnessOperationCoordinator(),
    entries,
    async instantiateAndSwap(entry) {
      entry.adapter = entry.provided ?? makeAdapter(`live-${entry.id}`);
      entryCount += 1;
      if (entry === original) throw new Error('restore failed');
      return true;
    },
    adapters: {
      async unregister(id) {
        unregistered.push(id);
        if (id === 'first') throw new Error('unregister failed');
      },
    },
    log(level, message, data) {
      if (level === 'warn' && message.includes('cleanup failed')) {
        cleanupLogs.push(`${message}:${String(data?.['error'])}`);
      }
    },
    scheduleDisposal(_pluginId, task) {
      disposalTasks.push(task);
    },
  });
  const dispose = register('plugin-test', {
    id: 'provider-test',
    createAdapters: async () => [makeAdapter('first'), makeAdapter('second')],
  });
  await waitFor(() => entries.size === 2 && entryCount === 2);

  dispose();
  assert.equal(disposalTasks.length, 1);
  const disposalTask = disposalTasks[0];
  assert.ok(disposalTask);
  await assert.rejects(disposalTask(), /cleanup failed/);
  assert.deepEqual(unregistered.sort(), ['first', 'second']);
  assert.equal(
    entries.get('first'),
    original,
    'the displaced entry is restored even when cleanup logs a failure',
  );
  assert.equal(entries.has('second'), false, 'one restore failure does not skip another adapter');
  assert.deepEqual(cleanupLogs, ["plugin 'plugin-test' adapter 'first' cleanup failed:unregister failed"]);
});

test('scheduler release attempts every owned cancellation and aggregates failures', () => {
  const cancellations: string[] = [];
  let index = 0;
  const activation = createPluginHostPortActivation({
    ...createWebHostPorts(),
    scheduler: {
      setTimeout: () => ({
        cancel: () => {
          cancellations.push('timeout');
          throw new Error('cancel failed');
        },
      }),
      setInterval: () => ({
        cancel: () => {
          cancellations.push('interval');
        },
      }),
      sleep: async () => {
        index += 1;
      },
    },
  });
  activation.ports.scheduler.setTimeout(() => {
    index += 1;
  }, 1);
  activation.ports.scheduler.setInterval(() => {
    index += 1;
  }, 1);

  assert.throws(activation.release, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 1);
    assert.match(String(error.errors[0]), /cancel failed/);
    return true;
  });
  assert.deepEqual(cancellations, ['timeout', 'interval']);
  assert.doesNotThrow(activation.release);
  assert.equal(index, 0);
});

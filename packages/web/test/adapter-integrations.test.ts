import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { boot, post } from './helpers.ts';

test('adapter integrations: generic plugin contributions inspect and install through routes', async () => {
  const installed = new Set<string>();
  const adapter = defineAdapter({
    id: 'synthetic',
    name: 'Synthetic Harness',
    tier: 'T2',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: { structured: false },
    onNoAnswer: 'deny',
    async probe() {
      return { installed: true, binary: 'synthetic', version: '1.0.0', auth: { state: 'unknown' } };
    },
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async inspectIntegrations({ targets }) {
      return targets.map((target) => ({
        id: target.id,
        kind: target.kind,
        installed: installed.has(target.id),
        supported: true,
        ...(installed.has(target.id) ? { upToDate: true } : {}),
      }));
    },
    async installIntegration({ target }) {
      installed.add(target.id);
      return {
        id: target.id,
        kind: target.kind,
        installed: true,
        supported: true,
        upToDate: true,
      };
    },
  });
  const booted = await boot({
    wrappers: { adapters: [adapter], adapterSpecs: [] },
    specs: [],
    pluginSources: [],
  });
  try {
    const empty = await booted.call<{
      integrations: Array<{ id: string }>;
      adapters: Array<{ adapterId: string; statuses: unknown[] }>;
    }>('/api/adapters/integrations');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.integrations, []);
    assert.equal(empty.body.adapters.length, 1);

    booted.server.integrations.register({
      id: 'synthetic-tool',
      kind: 'mcp',
      name: 'synthetic-server',
      title: 'Synthetic tool',
      description: 'Registered by a plugin',
      async load({ bin }) {
        return {
          mcp: { name: 'synthetic-server', transport: 'stdio', command: bin, args: ['serve'] },
        };
      },
    });
    const initial = await booted.call<{
      integrations: Array<{ id: string; kind: string; title: string }>;
      adapters: Array<{
        adapterId: string;
        statuses: Array<{ id: string; installed: boolean; supported: boolean }>;
      }>;
    }>('/api/adapters/integrations');
    assert.equal(initial.status, 200);
    assert.deepEqual(
      initial.body.integrations.map((entry) => [entry.id, entry.kind]),
      [['synthetic-tool', 'mcp']],
    );
    const row = initial.body.adapters.find((entry) => entry.adapterId === 'synthetic');
    assert.ok(row);
    assert.equal(
      row.statuses.every((status) => status.installed === false),
      true,
    );
    assert.equal(
      row.statuses.every((status) => status.supported === true),
      true,
    );

    const one = await booted.call<{
      results: Array<{ adapterId: string; integrationId: string; ok: boolean }>;
    }>(
      '/api/adapters/integrations/install',
      post({ adapterId: 'synthetic', integrationId: 'synthetic-tool' }),
    );
    assert.equal(one.status, 200);
    assert.equal(one.body.results.length, 1);
    assert.equal(one.body.results[0]?.integrationId, 'synthetic-tool');
    assert.equal(one.body.results[0]?.ok, true);

    const afterOne = await booted.call<{
      adapters: Array<{
        adapterId: string;
        statuses: Array<{ id: string; installed: boolean; supported: boolean }>;
      }>;
    }>('/api/adapters/integrations');
    const rowAfterOne = afterOne.body.adapters.find((entry) => entry.adapterId === 'synthetic');
    assert.equal(rowAfterOne?.statuses.find((status) => status.id === 'synthetic-tool')?.installed, true);
  } finally {
    await booted.dispose();
  }
});

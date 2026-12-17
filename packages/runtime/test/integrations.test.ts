import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '../src/runtime.ts';

const target: IntegrationTarget = {
  id: 'dirijen-recall-mcp',
  kind: 'mcp',
  name: 'dirijen-recall',
  mcp: { name: 'dirijen-recall', transport: 'stdio', command: 'dirijen', args: ['recall', 'mcp'] },
};

test('adapters.inspectIntegrations/installIntegration delegate and report unsupported adapters', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-runtime-integrations-'));
  let installed = false;
  const supported = defineAdapter({
    id: 'synthetic-supported',
    name: 'Synthetic Supported',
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
      return targets.map((item) => ({
        id: item.id,
        kind: item.kind,
        installed,
        supported: true,
      }));
    },
    async installIntegration({ target: item }) {
      installed = true;
      return { id: item.id, kind: item.kind, installed: true, supported: true, upToDate: true };
    },
  });
  const unsupported = defineAdapter({
    id: 'synthetic-unsupported',
    name: 'Synthetic Unsupported',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: { structured: false },
    onNoAnswer: 'deny',
    async probe() {
      return { installed: true, binary: 'synthetic', version: '1.0.0', auth: { state: 'unknown' } };
    },
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
  const dirijen = await createDirijen({
    stateDir: join(root, 'state'),
    adapters: [supported, unsupported],
  });
  try {
    const before = await dirijen.adapters.inspectIntegrations('synthetic-supported', { targets: [target] });
    assert.equal(before[0]?.installed, false);
    assert.equal(before[0]?.supported, true);
    const result = await dirijen.adapters.installIntegration('synthetic-supported', { target });
    assert.equal(result.installed, true);
    const after = await dirijen.adapters.inspectIntegrations('synthetic-supported', { targets: [target] });
    assert.equal(after[0]?.installed, true);

    const unsupportedStatuses = await dirijen.adapters.inspectIntegrations('synthetic-unsupported', {
      targets: [target],
    });
    assert.equal(unsupportedStatuses[0]?.supported, false);
    assert.equal(unsupportedStatuses[0]?.installed, false);
    await assert.rejects(
      () => dirijen.adapters.installIntegration('synthetic-unsupported', { target }),
      /cannot install integrations/,
    );
  } finally {
    await dirijen.close();
    await rm(root, { recursive: true, force: true });
  }
});

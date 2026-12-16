import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Dirijen } from '@dirijen/protocol';
import { runConformance } from '../src/conformance/suite.ts';

const fakeDirijen = (info: Record<string, unknown>): Dirijen =>
  ({
    adapters: {
      get: async () => ({
        probe: { installed: true, version: '1.0.0' },
        auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed' },
        attention: { structured: false },
        ...info,
      }),
    },
  }) as unknown as Dirijen;

const c11 = async (info: Record<string, unknown>) =>
  (await runConformance(fakeDirijen(info), 'x')).find((r) => r.id === 'C11');

test('C11 passes when a non-structured adapter declares onNoAnswer', async () => {
  const r = await c11({ onNoAnswer: 'deny' });
  assert.equal(r?.pass, true);
  assert.notEqual(r?.skipped, true);
});

test('C11 fails when a non-structured adapter omits onNoAnswer', async () => {
  const r = await c11({});
  assert.equal(r?.pass, false);
  assert.notEqual(r?.skipped, true);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AgentAdapter, CONTRACT_VERSION } from '@dirijen/protocol';
import { resolveAdapterExports } from '../src/adapter-loader.ts';

const adapter: AgentAdapter = {
  contract: CONTRACT_VERSION,
  id: 'fallback',
  name: 'Fallback',
  tier: 'T2',
  capabilities: { streaming: true, resume: false, mcp: false, images: false },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: {
    structured: false,
    kinds: [],
    outcomes: [],
    persistence: 'none',
    policyBinding: false,
    policyIntercept: false,
  },
  probe: async () => ({ installed: false, reason: 'test double' }),
  async *run() {},
};

test('resolveAdapterExports falls back to default when createAdapter yields no adapter', async () => {
  const resolved = await resolveAdapterExports({
    createAdapter: () => ({ notAnAdapter: true }),
    default: adapter,
  });
  assert.equal(resolved.ok, true);
  if (resolved.ok) assert.deepEqual(resolved.adapters, [adapter]);
});

test('resolveAdapterExports keeps factory throws as factory-failed without fallback', async () => {
  const resolved = await resolveAdapterExports({
    createAdapter: () => {
      throw new Error('boom');
    },
    default: adapter,
  });
  assert.equal(resolved.ok, false);
  if (!resolved.ok) assert.equal(resolved.reason, 'factory-failed');
});

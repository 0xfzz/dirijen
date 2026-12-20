import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentAdapter } from '@dirijen/protocol';
import { resolveAdapterExports } from '../src/adapter-loader.ts';

const adapter = { id: 'fallback', run: async () => undefined } as unknown as AgentAdapter;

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

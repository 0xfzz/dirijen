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

test('tool event hygiene validates canonical activity and rejects inline binary outside media inputs', async () => {
  const { validateToolEventHygiene } = await import('../src/conformance/tool-hygiene.ts');
  const valid = validateToolEventHygiene({
    type: 'tool.call',
    id: 'c1',
    name: 'read',
    activity: { operation: 'read', subject: { type: 'file', path: 'example.ts' } },
  });
  assert.equal(valid.ok, true, valid.errors.join('; '));
  const withMediaInput = validateToolEventHygiene({
    type: 'tool.result',
    id: 'c1',
    status: 'ok',
    result: '[redacted]',
    activity: {
      operation: 'read',
      content: [{ type: 'media', media: { mediaType: 'image/png', data: `A${'A'.repeat(600)}` } }],
    },
  });
  assert.equal(withMediaInput.ok, true, withMediaInput.errors.join('; '));
  const leaked = validateToolEventHygiene({
    type: 'tool.result',
    id: 'c1',
    status: 'ok',
    result: { data: `data:image/png;base64,${'A'.repeat(600)}` },
    activity: { operation: 'read' },
  });
  assert.equal(leaked.ok, false);
  assert.ok(leaked.errors.some((error) => error.includes('inline base64')));
  const badShape = validateToolEventHygiene({
    type: 'tool.call',
    id: 'c2',
    name: 'x',
    activity: { operation: 'not-an-op' as never },
  });
  assert.equal(badShape.ok, false);
  const result = (
    await runConformance(fakeDirijen({ onNoAnswer: 'deny', attention: { structured: true } }), 'x')
  ).find((r) => r.id === 'C19');
  assert.equal(result?.pass, true);
});

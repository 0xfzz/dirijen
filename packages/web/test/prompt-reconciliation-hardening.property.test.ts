import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { fingerprintPromptRequest } from '../src/server/prompt-requests.ts';
import { fcParams } from './setup-fc.ts';

test('prompt fingerprints are stable across recursive JSON key insertion order', async () => {
  await fc.assert(
    fc.property(
      fc.uniqueArray(fc.string({ minLength: 1, maxLength: 12 }), {
        selector: (value) => value,
        minLength: 1,
        maxLength: 12,
      }),
      fc.array(fc.oneof(fc.string(), fc.boolean(), fc.integer(), fc.constant(null)), {
        minLength: 12,
        maxLength: 12,
      }),
      fc.string({ maxLength: 128 }),
      fc.integer({ min: 1, max: 60_000 }),
      (keys, values, clientRequestId, timeoutMs) => {
        const forward: Record<string, unknown> = {};
        const reverse: Record<string, unknown> = {};
        keys.forEach((key, index) => {
          forward[key] = values[index];
        });
        for (const key of [...keys].reverse()) {
          reverse[key] = values[keys.indexOf(key)];
        }
        const first = fingerprintPromptRequest({
          sessionId: 'session-1',
          body: { text: 'stable', nested: forward, clientRequestId },
          defaultAttentionTimeoutMs: timeoutMs,
        });
        const second = fingerprintPromptRequest({
          sessionId: 'session-1',
          body: { text: 'stable', nested: reverse, clientRequestId, timeoutMs },
          defaultAttentionTimeoutMs: timeoutMs,
        });
        assert.equal(first, second);
      },
    ),
    fcParams,
  );
});

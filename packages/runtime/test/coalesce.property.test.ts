import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { Session } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { createCoalescedSessionWriter } from '../src/store/coalesce.ts';
import { session } from './session-fixture.ts';

test('retry budget preserves failed intent across every bounded policy', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 8 }), async (maxRetries) => {
      const dirty = new Map<string, Session>([['s1', session('pending', 1)]]);
      const original = dirty.get('s1');
      const delays: number[] = [];
      const retries: (() => void)[] = [];
      let writes = 0;
      const writer = createCoalescedSessionWriter({
        ctx: createCtx({ quiet: true }),
        dirtySessions: dirty,
        readOnly: false,
        isClosed: () => false,
        maxRetries,
        retryDelayMs: () => 1_000_000,
        scheduleRetry: (retry, delay) => {
          retries.push(retry);
          delays.push(delay);
        },
        writeDirty: (batch) => {
          assert.equal(batch.length, 1);
          writes += 1;
          throw new Error('injected failure');
        },
      });
      writer.schedule();
      await Promise.resolve();
      while (retries.length > 0) retries.shift()?.();
      assert.equal(writes, maxRetries + 1);
      assert.equal(dirty.get('s1'), original);
      assert.equal(delays.length, maxRetries);
      assert.ok(delays.every((delay) => Number.isFinite(delay) && delay >= 0 && delay <= 2000));
    }),
    { numRuns: 32 },
  );
});

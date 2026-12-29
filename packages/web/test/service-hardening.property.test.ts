import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createNativeSearchCache } from '../src/server/routes/native-session-search.ts';
import { fcParams } from './setup-fc.ts';

test('native cache admits exactly the values that fit both retention limits', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          nativeId: fc.string({ maxLength: 8 }),
          cwd: fc.string({ maxLength: 8 }),
        }),
        { maxLength: 4 },
      ),
      fc.integer({ min: 1, max: 4 }),
      fc.integer({ min: 1, max: 32 }),
      async (items, maxSessions, maxContentBytes) => {
        const cache = createNativeSearchCache({ maxSessions, maxContentBytes });
        const encoder = new TextEncoder();
        const contentBytes = items.reduce(
          (total, item) =>
            total + encoder.encode(item.nativeId).byteLength + encoder.encode(item.cwd).byteLength,
          0,
        );
        let loads = 0;
        const loader = async () => {
          loads += 1;
          return items;
        };

        assert.deepEqual(await cache.getOrLoad('adapter\\0cwd', loader), items);
        assert.deepEqual(await cache.getOrLoad('adapter\\0cwd', loader), items);
        const fits = items.length <= maxSessions && contentBytes <= maxContentBytes;
        assert.equal(loads, fits ? 1 : 2);
      },
    ),
    fcParams,
  );
});

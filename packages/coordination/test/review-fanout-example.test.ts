/** Keeps `examples/review-fanout.ts` honest: it compiles and runs against the real port. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewFanOut } from '../examples/review-fanout.ts';
import { createInProcessCoordination } from '../src/index.ts';
import { withWorld } from './world.ts';

test('the review fan-out example gathers every reviewer and records the result', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const result = await reviewFanOut(createInProcessCoordination(w.service), {
      cwd: w.dir,
      rootId: coord.rootId,
      profileIds: ['ok', 'ok'],
      brief: 'review the change',
      timeoutMs: 8_000,
    });
    assert.equal(result.reviews.length, 2);
    assert.deepEqual(result.failed, []);
    assert.deepEqual((await w.service.state.get(coord.rootId, 'review-fanout:result'))?.value, result);
  });
});

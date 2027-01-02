import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentAdapter, Model } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { applyModelWindows, withModelWindows } from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

const id = fc.constantFrom('a', 'b', 'c', '__proto__');
const size = fc.oneof(fc.integer(), fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, 0));
const model = fc.record({ id, contextWindow: size }, { requiredKeys: ['id'] });

test('property: only unsized models take a catalogue window, and only a usable one', async () => {
  await fc.assert(
    fc.property(fc.array(model), fc.array(fc.tuple(id, size)), (models, entries) => {
      const windows = new Map(entries);
      const sized = applyModelWindows(models, windows);
      assert.deepEqual(
        sized.map((m) => m.id),
        models.map((m) => m.id),
      );
      for (const [index, before] of models.entries()) {
        const after = sized[index]?.contextWindow;
        if (!Object.is(after, before.contextWindow)) {
          assert.ok(after !== undefined && Number.isFinite(after) && after > 0);
          assert.equal(after, windows.get(before.id));
        }
      }
      assert.deepEqual(applyModelWindows(sized, windows), sized);
    }),
    fcParams,
  );
});

test('an unreadable catalogue leaves the model list as listed', async () => {
  const models: Model[] = [{ id: 'a' }];
  const listed = { models: async () => models } as Pick<AgentAdapter, 'models'> as AgentAdapter;
  const wrapped = withModelWindows(listed, async () => {
    throw new Error('no cache');
  });
  assert.deepEqual(await wrapped.models?.(), models);
});

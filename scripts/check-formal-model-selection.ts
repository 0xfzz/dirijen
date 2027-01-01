import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import fc from 'fast-check';
import { parseFormalShard, selectFormalModels, shardFormalModels } from './lib/formal-model-selection.ts';

const models = [
  '/workspace/packages/a/formal/a.tla.ts',
  '/workspace/packages/a/formal/b.tla.ts',
  '/workspace/packages/b/formal/c.tla.ts',
  '/workspace/plugins/c/formal/d.tla.ts',
];

test('formal selection preserves the default all-model contract', () => {
  assert.deepEqual(selectFormalModels(models, [], '/workspace'), models);
  assert.deepEqual(selectFormalModels(models, ['packages/a/formal/a.tla.ts'], '/workspace'), [models[0]]);
  assert.deepEqual(selectFormalModels(models, ['packages/a'], '/workspace'), models.slice(0, 2));
  assert.throws(() => selectFormalModels(models, ['packages/a/missing'], '/workspace'), /matched no models/);
  assert.throws(() => selectFormalModels(models, ['../outside'], '/workspace'), /outside the repository/);
  assert.throws(() => selectFormalModels(models, ['..'], '/workspace'), /outside the repository/);
  assert.deepEqual(
    selectFormalModels(models, ['packages/a', 'packages/a/formal/a.tla.ts'], '/workspace'),
    models.slice(0, 2),
  );
});

test('formal selection is deterministic, rooted, and deduplicated', async () => {
  fc.assert(
    fc.property(
      fc.subarray(models),
      fc.subarray(['packages/a', 'plugins/c', 'packages/a/formal/b.tla.ts']),
      (cases, selectors) => {
        if (selectors.length > 0) {
          const hasOverlap = cases.some((model) =>
            selectors.some((selector) => model.startsWith(resolve('/workspace', selector))),
          );
          if (!hasOverlap) {
            assert.throws(() => selectFormalModels(cases, selectors, '/workspace'), /matched no models/);
            return;
          }
        }
        const selected = selectFormalModels(cases, selectors, '/workspace');
        assert.ok(selected.every((model) => cases.includes(model)));
        assert.equal(new Set(selected).size, selected.length);
        assert.deepEqual(selected, selectFormalModels(cases, selectors, '/workspace'));
        for (const file of selected) assert.equal(resolve(file).startsWith('/workspace/'), true);
      },
    ),
    { numRuns: 128 },
  );
});

test('formal sharding partitions all models evenly without overlap', () => {
  fc.assert(
    fc.property(
      fc
        .array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 60 })
        .map((items) => [...new Set(items)]),
      fc.integer({ min: 1, max: 8 }),
      (items, total) => {
        const seen: string[] = [];
        for (let index = 1; index <= total; index += 1) {
          seen.push(...shardFormalModels(items, parseFormalShard(`${index}/${total}`)));
        }
        assert.equal(seen.length, items.length);
        assert.deepEqual(new Set(seen), new Set(items));
      },
    ),
    { numRuns: 100 },
  );
  assert.throws(() => parseFormalShard('0/4'), /1 <= index <= total/);
  assert.throws(() => parseFormalShard('5/4'), /1 <= index <= total/);
  assert.throws(() => parseFormalShard('abc'), /<index>\/<total>/);
});

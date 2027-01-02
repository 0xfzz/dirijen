/**
 * Port allocation and config parsing over arbitrary input.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSafeRelativePath } from '@dirijen/platform';
import * as fc from 'fast-check';
import { CoordError } from '../src/index.ts';
import { allocatePort } from '../src/workspace/provision/port.ts';
import { parseWorktreeConfig } from '../src/workspace/provision/worktree-config.ts';
import { fcParams } from './setup-fc.ts';

test('property: an allocated port is the lowest free slot above the base', async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 1024, max: 60_000 }),
      fc.integer({ min: 1, max: 1000 }),
      fc.uniqueArray(fc.integer({ min: 1, max: 30 })),
      (base, step, slots) => {
        const taken = new Set(slots.map((slot) => base + slot * step).filter((port) => port <= 65_535));
        let port: number;
        try {
          port = allocatePort(base, step, taken);
        } catch (error) {
          assert.ok(error instanceof CoordError && error.code === 'CAP_EXCEEDED');
          return;
        }
        assert.ok(port > base && port <= 65_535 && !taken.has(port));
        assert.equal((port - base) % step, 0);
        for (let lower = base + step; lower < port; lower += step) assert.ok(taken.has(lower));
      },
    ),
    fcParams,
  );
});

const pathLike = fc
  .array(fc.constantFrom('..', '.', '', 'a', '.git', '.GIT', '.env*', '**', 'C:'), {
    minLength: 1,
    maxLength: 4,
  })
  .chain((segments) => fc.constantFrom('/', '\\').map((separator) => segments.join(separator)));

test('property: a config either fails typed or only names paths inside the repository', async () => {
  const candidate = fc.oneof(
    fc.string(),
    fc.jsonValue().map((value) => JSON.stringify(value)),
    fc.record({ copy: fc.array(pathLike, { maxLength: 4 }) }).map((value) => JSON.stringify(value)),
  );
  await fc.assert(
    fc.property(candidate, (text) => {
      try {
        for (const pattern of parseWorktreeConfig(text).copy) {
          assert.ok(isSafeRelativePath(pattern));
          assert.ok(!pattern.split(/[\\/]/).includes('..') && !/^[\\/]/.test(pattern));
        }
      } catch (error) {
        assert.ok(error instanceof CoordError && error.code === 'INVALID_STATE', String(error));
      }
    }),
    fcParams,
  );
});

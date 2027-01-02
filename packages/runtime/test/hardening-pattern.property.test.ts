import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { compileSafePattern } from '../src/views/lower.ts';
import { fcParams } from './setup-fc.ts';

test('property: every bounded malformed trailing-escape pattern becomes an exact literal matcher', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.constantFrom('a', '[', ']', '\\'), { maxLength: 40 }).map((parts) => parts.join('')),
      (prefix) => {
        const pattern = `${prefix}a\\`;
        assert.throws(() => new RegExp(pattern));
        const fallback = compileSafePattern(pattern);
        assert.equal(fallback.test(pattern), true);
        assert.equal(fallback.test(`${prefix}x`), false);
      },
    ),
    { ...fcParams, numRuns: 100 },
  );
});

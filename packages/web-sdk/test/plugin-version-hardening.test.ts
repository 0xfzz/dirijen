import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { satisfiesApiVersion } from '../src/plugins/lifecycle-types.ts';
import { satisfiesSemverRange } from '../src/plugins/semver.ts';

test('R17 exact prereleases opt into only their matching comparator tuple', () => {
  assert.equal(satisfiesSemverRange('1.0.0-beta', '1.0.0-beta'), true);
  assert.equal(satisfiesSemverRange('1.0.0-beta.1', '^1.0.0-beta'), true);
  assert.equal(satisfiesSemverRange('1.0.0-alpha', '^1.0.0-beta'), false);
  assert.equal(satisfiesSemverRange('1.0.0-beta', '^1.0.0'), false);
  assert.equal(satisfiesSemverRange('1.0.1-alpha', '^1.0.0'), false);
  assert.equal(satisfiesSemverRange('2.0.0-beta', '^1.0.0'), false);
  assert.equal(satisfiesSemverRange('1.1.0-alpha', '>=1.0.0-beta <2.0.0'), false);
  assert.equal(satisfiesSemverRange('1.1.0', '>=1.0.0-beta <2.0.0'), true);
  assert.equal(satisfiesApiVersion('^1.0.0', '1.0.1-alpha'), false);
  assert.equal(satisfiesApiVersion('1.0.0-beta', '1.0.0-beta'), true);
});

test('R17 malformed numeric identifiers, versions and cross-line ranges are rejected', () => {
  for (const [version, range] of [
    ['01.0.0', '*'],
    ['1.01.0', '*'],
    ['1.0.01', '*'],
    ['1.0.0-01', '*'],
    ['1.0.0-alpha..1', '*'],
    ['1.0.0-', '*'],
    ['1.0.0-alpha_1', '*'],
    ['1.2', '^1.0.0'],
    ['1.0.0', '01.x'],
    ['1.0.0', '>=1.0.0\n<2.0.0'],
    ['1.0.0', '>=1.0.0\r\n<2.0.0'],
    ['1.0.0', '1.0.0 ||'],
    ['1.0.0', '||'],
  ] as const) {
    assert.equal(satisfiesSemverRange(version, range), null, `${version} / ${JSON.stringify(range)}`);
  }
  // Existing missing/unparseable host compatibility is an additive, separate
  // lifecycle fallback; the wire parser itself never accepts malformed input.
  assert.equal(satisfiesApiVersion('unparsed-range', '1.2.3'), true);
  assert.equal(satisfiesApiVersion('1.2.3', 'not-semver'), true);
});

test('R17 prerelease range properties stay crash-free and never widen to other tuples', async () => {
  const numericIdentifier = fc.integer({ min: 0, max: 20 });
  const prereleaseIdentifiers = fc.constantFrom('alpha', 'beta', 'rc', '0', '1', '10');
  const core = fc
    .tuple(numericIdentifier, numericIdentifier, numericIdentifier)
    .map(([major, minor, patch]) => `${major}.${minor}.${patch}`);
  const prerelease = fc
    .array(prereleaseIdentifiers, { minLength: 1, maxLength: 3 })
    .map((parts) => parts.join('.'));

  await fc.assert(
    fc.property(core, prerelease, (stable, suffix) => {
      const version = `${stable}-${suffix}`;
      assert.equal(satisfiesSemverRange(version, version), true);
      assert.equal(satisfiesSemverRange(version, `^${stable}`), false);
      assert.equal(satisfiesSemverRange(`${version}-extra`, `^${stable}`), false);
      const malformed = `^${stable}\n<999.0.0`;
      assert.equal(satisfiesSemverRange(stable, malformed), null);
    }),
    { numRuns: 100 },
  );
});

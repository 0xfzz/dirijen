/**
 * Redaction invariants, quantified: a planted synthetic secret never
 * survives redaction wherever it lands in arbitrary surrounding text, and
 * plain prose built from ordinary words is never touched. Constructive
 * generation only — no preconditions, no filtering.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { redactSecrets } from '../src/redact.ts';
import { fcParams } from './setup-fc.ts';

interface PlantedSecret {
  planted: string;
  /** The segment that must not survive anywhere in the output. */
  forbidden: string;
}

const SECRETS: readonly PlantedSecret[] = [
  { planted: 'sk-ant-SYNTHETICsegmentABCDEF123456', forbidden: 'SYNTHETICsegmentABCDEF123456' },
  { planted: 'Bearer SYNTHETICbearerSegment123456', forbidden: 'SYNTHETICbearerSegment123456' },
  {
    planted:
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzeW50aGV0aWMxMjM0NTY3ODkwIn0.SYSIGnatureSegment123456',
    forbidden: 'SYSIGnatureSegment123456',
  },
  { planted: 'AKIAIOSFODNN7SYNTHET', forbidden: 'AKIAIOSFODNN7SYNTHET' },
  { planted: 'drj_agent_SYNTHETICtoken123456', forbidden: 'SYNTHETICtoken123456' },
  { planted: 'drj_coord_SYNTHETICcoord123456', forbidden: 'SYNTHETICcoord123456' },
  { planted: 'password=SYNTHETICpasswordSegment99', forbidden: 'SYNTHETICpasswordSegment99' },
  {
    planted: 'https://user:SYNTHETICurlSegment@example.com',
    forbidden: 'SYNTHETICurlSegment',
  },
  {
    planted: '-----BEGIN PRIVATE KEY-----\nSYNTHETICpemSegmentBody\n-----END PRIVATE KEY-----',
    forbidden: 'SYNTHETICpemSegmentBody',
  },
  { planted: 'APP_SECRET=SYNTHETICenvSegment123', forbidden: 'SYNTHETICenvSegment123' },
  { planted: 'synthetic.user@example.com', forbidden: 'synthetic.user@example.com' },
] as const;

test('property: a planted secret never survives, whatever surrounds it', async () => {
  await fc.assert(
    fc.property(fc.tuple(fc.string(), fc.constantFrom(...SECRETS), fc.string()), ([left, secret, right]) => {
      // Newline-separated: the planted secret gets its own line, which is
      // where credentials actually appear — and what the env-line rule anchors to.
      const result = redactSecrets(`${left}\n${secret.planted}\n${right}`);
      assert.ok(
        !result.text.includes(secret.forbidden),
        `secret segment survived: ${JSON.stringify(secret.forbidden)}`,
      );
      assert.ok(result.count >= 1, 'the planted secret was counted as redacted');
    }),
    { ...fcParams, numRuns: 100 },
  );
});

test('property: ordinary prose words are never redacted', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.constantFrom('alpha', 'beta', 'gamma', 'delta', ' ', '.', '-'), { maxLength: 60 }),
      (parts) => {
        const text = parts.join('');
        const result = redactSecrets(text);
        assert.equal(result.text, text);
        assert.equal(result.count, 0);
      },
    ),
    { ...fcParams, numRuns: 100 },
  );
});

test('redactSecrets handles query params, already-redacted values, and Bearer assignment safely', () => {
  const queryHit = redactSecrets('https://example.com/cb?access_token=secret123&token=[REDACTED]');
  assert.equal(queryHit.text, 'https://example.com/cb?access_token=[REDACTED]&token=[REDACTED]');
  assert.equal(queryHit.count, 1);

  const alreadyRedacted = redactSecrets(
    'https://user:[REDACTED]@example.com password=[REDACTED] authorization: Bearer [REDACTED] APP_SECRET=[REDACTED]',
  );
  assert.equal(alreadyRedacted.count, 0);
});

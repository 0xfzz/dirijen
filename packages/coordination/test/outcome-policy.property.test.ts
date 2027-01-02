import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  appendTail,
  classifyStopReason,
  earlyEndReport,
  isFatalTurnError,
  tailChars,
} from '../src/policy/outcome.ts';
import { fcParams } from './setup-fc.ts';

test('outcome-policy.property: tailChars is a bounded suffix and idempotent', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 200 }), fc.integer({ min: 1, max: 100 }), (text, max) => {
      const tail = tailChars(text, max);
      assert.ok(tail.length <= max);
      assert.ok(text.endsWith(tail));
      assert.equal(tailChars(tail, max), tail);
    }),
    fcParams,
  );
});

test('outcome-policy.property: a rolling buffer equals the tail of everything appended', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.string({ maxLength: 40 }), { maxLength: 12 }),
      fc.integer({ min: 1, max: 60 }),
      (chunks, max) => {
        const rolled = chunks.reduce((buffer, chunk) => appendTail(buffer, chunk, max), '');
        assert.equal(rolled, tailChars(chunks.join(''), max));
      },
    ),
    fcParams,
  );
});

test('outcome-policy.property: only cut-off and refusal reasons end a turn early', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 20 }), (reason) => {
      const verdict = classifyStopReason(reason);
      const early = reason === 'max_tokens' || reason === 'max_turn_requests' || reason === 'refusal';
      assert.equal(verdict !== 'complete', early);
    }),
    fcParams,
  );
  assert.equal(classifyStopReason('end_turn'), 'complete');
});

test('outcome-policy.property: early-end reports fail, stay in bounds and keep the headline', async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom('cut_off', 'refused'),
      fc.string({ maxLength: 20 }),
      fc.string({ maxLength: 300 }),
      fc.integer({ min: 80, max: 400 }),
      (verdict, reason, partial, max) => {
        const report = earlyEndReport(verdict, reason, partial, max);
        assert.equal(report.outcome, 'failed');
        assert.ok(report.summary.length <= max);
        assert.ok(report.summary.startsWith(verdict === 'refused' ? 'Turn refused' : 'Turn cut off'));
      },
    ),
    fcParams,
  );
});

test('outcome-policy.property: errors are fatal unless the harness says otherwise', () => {
  assert.equal(isFatalTurnError({}), true);
  assert.equal(isFatalTurnError({ fatal: true }), true);
  assert.equal(isFatalTurnError({ fatal: false }), false);
});

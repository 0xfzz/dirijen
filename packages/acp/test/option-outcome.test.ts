import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionOutcome } from '@dirijen/protocol/adapter';
import { optionForOutcome } from '../src/transport/protocol.ts';

const native = [
  { optionId: 'yes', kind: 'allow_once' },
  { optionId: 'no', kind: 'reject_once' },
];

test('optionForOutcome never allows on a non-permission outcome (fails closed)', () => {
  const outcomes: AttentionOutcome[] = [
    { type: 'answers', values: { q: 'a' } },
    { type: 'submitted', values: {} },
    { type: 'rejected' },
    { type: 'cancelled' },
    { type: 'timed_out' },
    { type: 'deferred' },
  ];
  for (const outcome of outcomes) {
    assert.equal(optionForOutcome(outcome, native).optionId, 'no', outcome.type);
  }
  assert.equal(optionForOutcome({ type: 'approved' }, native).optionId, 'yes');
});

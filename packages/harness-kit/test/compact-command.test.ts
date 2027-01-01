import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactCommandInput } from '../src/index.ts';

test('only `/compact` itself is the command, with whatever follows as instructions', () => {
  assert.equal(compactCommandInput('  /Compact  '), '');
  assert.equal(compactCommandInput('/compact keep the plan'), 'keep the plan');
  for (const other of ['/compaction', 'please /compact', 'compact']) {
    assert.equal(compactCommandInput(other), undefined, other);
  }
});

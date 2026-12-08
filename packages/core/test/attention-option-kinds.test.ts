import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ATTENTION_OPTION_KINDS, toAttentionOptionKind } from '../src/contract/attention.ts';

test('every option kind, including allow_session, is a known kind', () => {
  assert.deepEqual(
    [...ATTENTION_OPTION_KINDS].sort(),
    ['allow_always', 'allow_once', 'allow_session', 'other', 'reject_always', 'reject_once'].sort(),
  );
  assert.equal(toAttentionOptionKind('allow_session'), 'allow_session');
  assert.equal(toAttentionOptionKind('bogus'), 'other');
  assert.equal(toAttentionOptionKind(undefined), 'other');
});

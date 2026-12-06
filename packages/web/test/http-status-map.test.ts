/** The wire consumes the SDK's status map, and an unknown attention id is a 400. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statusForErrorCode } from '@dirijen/web-sdk/server';
import { statusForErrorCode as routedStatus } from '../src/server/router.ts';
import { boot, post } from './helpers.ts';

test('the router re-exports the canonical SDK status map', () => {
  for (const code of ['ATTENTION_INVALID', 'ADAPTER_FAILED', 'INVALID_QUERY', 'NOT_FOUND']) {
    assert.equal(routedStatus(code), statusForErrorCode(code), code);
  }
});

test('answering an unknown attention request returns 400 ATTENTION_INVALID', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const res = await b.call('/api/attention/no-such-request/answer', post({ optionId: 'yes' }));
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'ATTENTION_INVALID');
});

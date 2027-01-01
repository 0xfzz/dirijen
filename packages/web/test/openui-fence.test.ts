/**
 * Tests for the composer prefill bus and OpenUI fence gating behavior.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  requestComposerPrefill,
  shouldRenderOpenUiFence,
  subscribeComposerPrefill,
} from '../src/client/lib/openui-config.ts';

test('requestComposerPrefill routes trimmed prompts only to the matching session subscriber', () => {
  const s1: string[] = [];
  const s2: string[] = [];
  const unsub1 = subscribeComposerPrefill('ses_1', (prompt) => s1.push(prompt));
  const unsub2 = subscribeComposerPrefill('ses_2', (prompt) => s2.push(prompt));

  try {
    assert.equal(requestComposerPrefill('ses_1', '  Inspect CI failure  '), true);
    assert.deepEqual(s1, ['Inspect CI failure']);
    assert.deepEqual(s2, []);

    assert.equal(requestComposerPrefill(undefined, 'hello'), false);
    assert.equal(requestComposerPrefill('ses_1', '   '), false);
    assert.equal(requestComposerPrefill('ses_missing', 'hello'), false);
  } finally {
    unsub1();
    unsub2();
  }

  assert.equal(requestComposerPrefill('ses_1', 'after unsub'), false);
  assert.deepEqual(s1, ['Inspect CI failure']);
});

test('shouldRenderOpenUiFence gates strictly on enabled && openui language', () => {
  assert.equal(shouldRenderOpenUiFence(false, 'openui'), false);
  assert.equal(shouldRenderOpenUiFence(false, 'openui-lang'), false);
  assert.equal(shouldRenderOpenUiFence(true, 'openui'), true);
  assert.equal(shouldRenderOpenUiFence(true, 'openui-lang'), true);
  assert.equal(shouldRenderOpenUiFence(true, 'json'), false);
  assert.equal(shouldRenderOpenUiFence(true, ''), false);
});

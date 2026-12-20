import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clamp, formatIdentifierLabel, isRecord, sleep } from '../src/index.ts';

test('isRecord rejects arrays, null, and primitives', () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord(Object.create(null)), true);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord(undefined), false);
  assert.equal(isRecord('value'), false);
  assert.equal(isRecord(3), false);
});

test('clamp handles bounds, infinities, and NaN deterministically', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-5, 0, 10), 0);
  assert.equal(clamp(15, 0, 10), 10);
  assert.equal(clamp(Number.NaN, 2, 8), 2);
  assert.equal(clamp(Number.POSITIVE_INFINITY, 2, 8), 2);
  assert.equal(clamp(Number.NEGATIVE_INFINITY, 2, 8), 2);
});

test('sleep resolves and can be aborted by signal', async () => {
  await sleep(1);
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const pending = sleep(60_000, controller.signal);
  controller.abort(reason);
  await assert.rejects(pending, (error: unknown) => error === reason);
  await assert.rejects(sleep(60_000, controller.signal), (error: unknown) => error === reason);
});

test('formatIdentifierLabel splits separators and handles empty ids', () => {
  assert.equal(formatIdentifierLabel('foo_bar-baz'), 'Foo Bar Baz');
  assert.equal(formatIdentifierLabel('  codex-cli  '), 'Codex Cli');
  assert.equal(formatIdentifierLabel('   '), '');
  assert.equal(formatIdentifierLabel('___'), '');
});

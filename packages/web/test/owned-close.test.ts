import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeOwnedResources } from '../src/server/owned-close.ts';

test('owned close continues past failures and preserves a single primary error', async () => {
  const calls: string[] = [];
  const failure = new Error('stop failed');
  await assert.rejects(
    () =>
      closeOwnedResources([
        {
          name: 'transport',
          close: () => {
            calls.push('transport');
            throw failure;
          },
        },
        {
          name: 'store',
          close: async () => {
            calls.push('store');
          },
        },
      ]),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(calls, ['transport', 'store']);
});

test('owned close aggregates all failures after attempting later resources', async () => {
  const calls: string[] = [];
  const first = new Error('first failure');
  const second = new Error('last failure');
  await assert.rejects(
    () =>
      closeOwnedResources([
        { name: 'first', close: () => Promise.reject(first) },
        { name: 'middle', close: () => calls.push('middle') },
        { name: 'last', close: () => Promise.reject(second) },
        { name: 'after', close: () => calls.push('after') },
      ]),
    (error: unknown) => {
      if (!(error instanceof AggregateError)) return false;
      assert.deepEqual(error.errors, [first, second]);
      assert.equal(error.cause, first);
      return true;
    },
  );
  assert.deepEqual(calls, ['middle', 'after']);
});

test('owned close bounds pending work and still releases dependent resources', async () => {
  const calls: string[] = [];
  const started = Date.now();
  await assert.rejects(
    () =>
      closeOwnedResources(
        [
          { name: 'hung resource', close: () => new Promise(() => {}) },
          { name: 'dependent resource', close: () => calls.push('released') },
        ],
        { stepTimeoutMs: 5 },
      ),
    /hung resource close exceeded 5ms/,
  );
  assert.ok(Date.now() - started < 1000, 'failed wait stays bounded');
  assert.deepEqual(calls, ['released']);
});

test('owned close retains a startup failure and rejects invalid deadlines before cleanup', async () => {
  const startup = new Error('startup refused');
  const cleanup = new Error('cleanup refused');
  await assert.rejects(
    () =>
      closeOwnedResources([{ name: 'partial store', close: () => Promise.reject(cleanup) }], {
        firstError: startup,
      }),
    (error: unknown) => {
      if (!(error instanceof AggregateError)) return false;
      assert.deepEqual(error.errors, [startup, cleanup]);
      assert.equal(error.cause, startup);
      return true;
    },
  );
  let called = false;
  await assert.rejects(
    () =>
      closeOwnedResources([{ name: 'never started', close: () => (called = true) }], {
        stepTimeoutMs: Number.NaN,
      }),
    RangeError,
  );
  assert.equal(called, false);
});

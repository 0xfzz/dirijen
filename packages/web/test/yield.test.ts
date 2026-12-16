import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { runChunked, yieldToMain } from '../src/client/lib/yield.ts';

describe('runChunked', () => {
  test('processes every unit exactly once, in order', async () => {
    const seen: number[] = [];
    const completed = await runChunked({
      length: 100,
      step: (start, end) => {
        for (let i = start; i < end; i += 1) seen.push(i);
      },
    });
    assert.equal(completed, true);
    assert.deepEqual(
      seen,
      Array.from({ length: 100 }, (_, i) => i),
    );
  });

  test('stops early when shouldStop fires', async () => {
    let calls = 0;
    const completed = await runChunked({
      length: 10_000,
      budgetMs: 1,
      step: () => {
        calls += 1;
      },
      shouldStop: () => calls >= 50,
    });
    assert.equal(completed, true);
    assert.ok(calls >= 50 && calls < 10_000, `expected early stop, got ${calls} calls`);
  });

  test('aborts promptly and reports incompletion', async () => {
    const controller = new AbortController();
    let calls = 0;
    const pending = runChunked({
      length: 100_000,
      budgetMs: 1,
      signal: controller.signal,
      step: () => {
        calls += 1;
        if (calls === 10) controller.abort();
      },
    });
    assert.equal(await pending, false);
    assert.ok(calls < 100_000);
  });

  test('yieldToMain resolves with an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await yieldToMain(controller.signal);
  });
});

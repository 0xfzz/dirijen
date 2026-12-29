import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import { runExec } from '../src/transport/exec.ts';

test('a missing executable reports ENOENT, not an ordinary nonzero exit', async () => {
  const observed: Array<{
    readonly type: string;
    readonly code?: string;
    readonly message?: string;
    readonly stopReason?: string;
  }> = [];
  for await (const event of runExec(createCtx({ quiet: true }), {
    argv: ['/tmp/dirijen-synthetic-missing-executable'],
    cwd: process.cwd(),
    mapLine: () => [],
  })) {
    observed.push(event);
  }
  const error = observed.find((event) => event.type === 'error');
  const completed = observed.find((event) => event.type === 'turn.completed');
  assert.equal(error?.code, 'ENOENT');
  assert.match(error?.message ?? '', /failed to start/);
  assert.equal(completed?.stopReason, 'error');
  assert.equal(
    observed.some((event) => event.code === 'EXIT_NONZERO'),
    false,
  );
});

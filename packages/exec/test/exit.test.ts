import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/core/adapter';
import { runExec } from '../src/index.ts';

const ctx = createCtx({ quiet: true });

async function stopReasonOf(script: string): Promise<{ stop: string | undefined; errors: number }> {
  let stop: string | undefined;
  let errors = 0;
  for await (const event of runExec(ctx, {
    argv: ['sh', '-c', script],
    cwd: process.cwd(),
    mapLine: () => [],
  })) {
    if (event.type === 'turn.completed') stop = event.stopReason;
    if (event.type === 'error') errors += 1;
  }
  return { stop, errors };
}

test('exec — a process that dies with a non-zero exit ends the turn as `error`', async () => {
  const { stop, errors } = await stopReasonOf('exit 9');
  assert.equal(stop, 'error', 'a bespoke `exit_9` would read as a normal ending');
  assert.equal(errors, 1, 'and the failure is reported, not swallowed');
});

test('exec — a clean exit with no turn end is an ordinary end_turn', async () => {
  assert.deepEqual(await stopReasonOf('exit 0'), { stop: 'end_turn', errors: 0 });
});

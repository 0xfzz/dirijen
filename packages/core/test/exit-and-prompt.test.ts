/**
 * Two regressions found by driving core through a real consumer (the sample web
 * client), pinned here so they fail in core's own suite, not only in the sample's.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/core';
import { createCtx } from '../src/core/ctx.ts';
import { runExec } from '../src/transport/exec.ts';
import { fakeSpec } from './helpers.ts';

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

test('a prompt with a NUL byte is refused before any state changes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-nul-'));
  const dirijen = await createDirijen({ stateDir: dir, adapterSpecs: [fakeSpec()] });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });
  const session = await dirijen.sessions.create({
    adapterId: 'fake',
    cwd: process.cwd(),
    onNoAnswer: 'allow_once',
  });

  await assert.rejects(dirijen.sessions.prompt(session.id, 'a\0b'), { code: 'INVALID_STATE' });
  assert.equal((await dirijen.sessions.get(session.id)).state, 'idle', 'no turn was started');
});

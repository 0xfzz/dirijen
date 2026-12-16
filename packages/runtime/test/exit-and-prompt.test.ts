/**
 * Core input validation invariants before state mutations.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/runtime';
import { fakeAdapter } from './helpers.ts';

test('a prompt with a NUL byte is refused before any state changes', async (t) => {
  const dir = await mkdtemp(joinDir());
  const dirijen = await createDirijen({ stateDir: dir, adapters: [fakeAdapter()] });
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

function joinDir() {
  return `${tmpdir()}/dirijen-nul-`;
}

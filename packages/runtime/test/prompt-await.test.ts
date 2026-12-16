/**
 * `PromptOpts.await` — return the handle, or await the turn. Not both, not neither.
 *
 * `await: false` was declared in the contract and ignored by the session loop, so a
 * UI had to fire-and-forget a promise it could not await, or block an HTTP request
 * for as long as a human took to answer. Now both values run the SAME turn; only
 * what the caller waits for differs.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import type { AgentAdapter, Dirijen } from '@dirijen/protocol';
import { createDirijen } from '@dirijen/runtime';
import { fakeAdapter, until } from './helpers.ts';

async function boot(t: TestContext): Promise<Dirijen> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-await-'));
  const adapters: AgentAdapter[] = [
    fakeAdapter({ perm: true }),
    fakeAdapter({ id: 'plain', selectModel: false }),
    fakeAdapter({ id: 'failer', fail: true }),
  ];
  // `interactive` so a raised request waits for this test to answer it — the case a
  // UI drives, and the one where a blocking `prompt()` would be unacceptable.
  const dirijen = await createDirijen({ stateDir: dir, interactive: true, adapters });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });
  return dirijen;
}

test('await: false hands back a running turn', async (t) => {
  const dirijen = await boot(t);
  const session = await dirijen.sessions.create({
    adapterId: 'fake',
    cwd: process.cwd(),
    onNoAnswer: 'deny',
  });

  const turn = await dirijen.sessions.prompt(session.id, 'blocking turn', {
    await: false,
    timeoutMs: 15_000,
  });

  assert.equal(turn.completedAt, null, 'the turn has not finished');
  assert.equal((await dirijen.sessions.get(session.id)).state, 'working');

  // ...and it is a real turn, already in the log, not a stub.
  const submitted = await dirijen.events.history({ sessionId: session.id, types: ['prompt.submitted'] });
  assert.equal(submitted.length, 1);
});

test('a fire-and-forget turn still settles exactly like an awaited one', async (t) => {
  const dirijen = await boot(t);
  const session = await dirijen.sessions.create({
    adapterId: 'fake',
    cwd: process.cwd(),
    onNoAnswer: 'deny',
  });

  await dirijen.sessions.prompt(session.id, 'blocking turn', { await: false, timeoutMs: 15_000 });
  await until(async () => (await dirijen.attention.list({ sessionId: session.id })).length > 0, {
    label: 'the ask',
  });

  const [request] = await dirijen.attention.list({ sessionId: session.id, pending: true });
  assert.ok(request);
  assert.equal(
    await dirijen.attention.answer(session.id, request.id, request.generation, {
      type: 'selected',
      optionId: 'yes',
    }),
    'accepted',
  );

  await until(async () => (await dirijen.sessions.get(session.id)).state === 'idle', {
    label: 'the turn to settle',
  });
  const completed = await dirijen.events.history({
    sessionId: session.id,
    types: ['turn.completed'],
  });
  assert.equal(completed.length, 1, 'exactly one turn.completed — not zero, not two');
});

test('the default (await: true) waits for the turn', async (t) => {
  const dirijen = await boot(t);
  const session = await dirijen.sessions.create({
    adapterId: 'plain',
    cwd: process.cwd(),
    onNoAnswer: 'allow_once',
  });

  const turn = await dirijen.sessions.prompt(session.id, 'echo me');
  assert.notEqual(turn.completedAt, null);
  assert.equal(turn.stopReason, 'end_turn');
  assert.equal(turn.text, 'echo: echo me');
});

test('guards still reject the call itself, even with await: false', async (t) => {
  const dirijen = await boot(t);
  const session = await dirijen.sessions.create({
    adapterId: 'plain',
    cwd: process.cwd(),
    onNoAnswer: 'allow_once',
  });

  const codeOf = (code: string) => (error: { code?: string }) => error.code === code;

  // A fire-and-forget turn must not swallow a caller mistake: validation happens
  // before anything is started, so these are rejections of THIS call.
  await assert.rejects(
    () => dirijen.sessions.prompt(session.id, '   ', { await: false }),
    codeOf('INVALID_STATE'),
  );
  await assert.rejects(
    () => dirijen.sessions.prompt(session.id, 'hi', { await: false, model: 'nope-9000' }),
    codeOf('MODEL_UNSUPPORTED'),
  );
  await assert.rejects(
    () => dirijen.sessions.prompt('ses_nope', 'hi', { await: false }),
    codeOf('SESSION_NOT_FOUND'),
  );

  // And no turn was started by any of them.
  assert.equal((await dirijen.sessions.get(session.id)).state, 'idle');
  const submitted = await dirijen.events.history({
    sessionId: session.id,
    types: ['prompt.submitted'],
  });
  assert.equal(submitted.length, 0);
});

test('a failing turn with await: false is recorded, not thrown or unhandled', async (t) => {
  const dirijen = await boot(t);
  const session = await dirijen.sessions.create({
    adapterId: 'failer',
    cwd: process.cwd(),
    onNoAnswer: 'allow_once',
  });

  const rejections: unknown[] = [];
  const onRejection = (reason: unknown): void => {
    rejections.push(reason);
  };
  process.on('unhandledRejection', onRejection);
  try {
    const turn = await dirijen.sessions.prompt(session.id, 'this will fail', { await: false });
    assert.equal(turn.completedAt, null);

    await until(async () => (await dirijen.sessions.get(session.id)).state !== 'working', {
      label: 'the failure to land',
    });
    assert.equal((await dirijen.sessions.get(session.id)).state, 'errored');
    // Give the rejection a tick to surface if it were unhandled.
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.off('unhandledRejection', onRejection);
  }

  assert.deepEqual(rejections, [], 'a background failure is state, not a crash');
});

test('an interrupt cancels a fire-and-forget turn', async (t) => {
  const dirijen = await boot(t);
  const session = await dirijen.sessions.create({
    adapterId: 'fake',
    cwd: process.cwd(),
    onNoAnswer: 'deny',
  });

  await dirijen.sessions.prompt(session.id, 'blocking turn', { await: false, timeoutMs: 15_000 });
  await until(async () => (await dirijen.attention.list({ sessionId: session.id })).length > 0, {
    label: 'the ask',
  });

  await dirijen.sessions.interrupt(session.id);
  // `blocked` is a legitimate intermediate state (the ask is still outstanding while
  // the turn unwinds), so wait for a TERMINAL state rather than merely "not working".
  await until(
    async () => ['cancelled', 'idle', 'errored'].includes((await dirijen.sessions.get(session.id)).state),
    { label: 'the turn to unwind', timeoutMs: 8000 },
  );
  assert.equal((await dirijen.sessions.get(session.id)).state, 'cancelled');
});

/**
 * The end-to-end loop: create a session, prompt, stream, project a transcript.
 *
 * This is the test that proves the core is real — everything below runs through
 * the same exec transport, FSM, event bus and transcript projector a UI would.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createDirijen } from '@dirijen/core';
import { defineAdapter } from '@dirijen/core/adapter';
import { assistantText, project } from '../src/core/transcript.ts';
import { createHarness, type Harness } from './helpers.ts';

const harnesses: Harness[] = [];
after(async () => {
  await Promise.all(harnesses.map((h) => h.dispose()));
});

const harness = async (opts = {}): Promise<Harness> => {
  const h = await createHarness(opts);
  harnesses.push(h);
  return h;
};

test('a full turn: session -> prompt -> stream -> transcript', async () => {
  const h = await harness();
  const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir, onNoAnswer: 'deny' });

  assert.equal(session.state, 'idle');
  assert.equal(session.parentSessionId, null, 'lineage field exists from day one');

  const turn = await h.sessions.prompt(session.id, 'hello world');
  const done = h.sessions.get(session.id);

  assert.equal(turn.stopReason, 'end_turn');
  assert.equal(done.state, 'done', 'a finished turn is `done` until observed');
  assert.equal(done.nativeId, turn.id === '' ? null : done.nativeId);
  assert.ok(done.nativeId, 'session.started carried a native id');

  // The transcript is the user's prompt plus the assistant's reply.
  const messages = h.sessions.messages(session.id);
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.role, 'user');
  assert.equal(messages[1]?.role, 'assistant');
  assert.equal(assistantText(messages), 'echo: hello world');

  // A tool call is ONE block whose status moved to `ok` — not two events.
  const toolBlocks = messages.flatMap((m) => m.blocks).filter((b) => b.type === 'tool_call');
  assert.equal(toolBlocks.length, 1);
  assert.deepEqual(
    { status: toolBlocks[0]?.status, name: toolBlocks[0]?.name },
    { status: 'ok', name: 'Read' },
  );
});

test('events carry seq, provenance and lineage', async () => {
  const h = await harness();
  const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
  await h.sessions.prompt(session.id, 'stream me');

  const events = h.bus.agentHistory({ sessionId: session.id });
  assert.ok(events.length > 0);
  assert.equal(events[0]?.type, 'session.started', 'session.started is first');
  const last = events[events.length - 1];
  assert.equal(last?.type, 'turn.completed', 'turn.completed is last');
  assert.equal(last?.sessionId, session.id);
  assert.equal(last?.adapterId, 'fake');
  assert.equal(last?.parentSessionId, null);

  const seqs = events.map((e) => e.seq);
  assert.deepEqual(
    seqs,
    [...seqs].sort((a, b) => a - b),
    'seq is monotonic',
  );
});

test('`seen` demotes done -> idle (herdr definition)', async () => {
  const h = await harness();
  const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
  await h.sessions.prompt(session.id, 'hi');
  assert.equal(h.sessions.get(session.id).state, 'done');

  h.sessions.seen(session.id);
  assert.equal(h.sessions.get(session.id).state, 'idle');
});

test('the transcript is rebuildable from the persisted log (FR-9)', async () => {
  const h = await harness();
  const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
  await h.sessions.prompt(session.id, 'persist me');
  await h.store.flush();

  const live = h.sessions.messages(session.id);

  // Rebuild from disk, exactly as a restart would.
  const log = await h.store.readLog();
  const rebuilt = project(log.filter((item) => item.sessionId === session.id));

  assert.deepEqual(rebuilt, live, 'projection from the log equals the live view');
});

test('a second prompt continues the same conversation', async () => {
  const h = await harness();
  const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
  await h.sessions.prompt(session.id, 'first');
  await h.sessions.prompt(session.id, 'second');

  const messages = h.sessions.messages(session.id);
  const users = messages.filter((m) => m.role === 'user');
  assert.equal(users.length, 2, 'both prompts are in one thread');
  assert.equal(assistantText(messages), 'echo: first\necho: second');

  // The harness was resumed with its native id on the second turn.
  const started = h.bus.agentHistory({ sessionId: session.id }).filter((e) => e.type === 'session.started');
  assert.equal(started.length, 2);
});

test('prompting while working is rejected as programmer error', async () => {
  const h = await harness();
  const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
  const first = h.sessions.prompt(session.id, 'slow');
  await assert.rejects(
    () => h.sessions.prompt(session.id, 'too soon'),
    /illegal lifecycle transition|INVALID_STATE/i,
  );
  await first;
});
test('T2 — a fatal error EVENT and a user interrupt end the turn correctly', async () => {
  // Regression: both paths used to be reported as `done`/`unknown`, because only a
  // THROWN error flipped the state. A harness that reports failure as an event, or
  // one that is stopped mid-turn, would have looked successful.
  const fails = defineAdapter({
    id: 'fails',
    name: 'Fails',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async probe() {
      return { installed: true, binary: 'x', version: '1', auth: { state: 'unknown' } };
    },
    async *run() {
      yield { type: 'session.started', sessionId: 'f1' };
      yield { type: 'error', message: 'the harness died', fatal: true };
    },
    resumeArgv: () => ['x'],
  });

  const hangs = defineAdapter({
    id: 'hangs',
    name: 'Hangs',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async probe() {
      return { installed: true, binary: 'y', version: '1', auth: { state: 'unknown' } };
    },
    async *run(opts) {
      yield { type: 'session.started', sessionId: 'h1' };
      await new Promise<void>((resolve) =>
        opts.signal?.addEventListener('abort', () => resolve(), { once: true }),
      );
      // A well-behaved adapter stops here; a sloppy one may still report an error.
      yield { type: 'error', message: 'terminated', fatal: true };
    },
    resumeArgv: () => ['y'],
  });

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-smoke-'));
  const dirijen = await createDirijen({ adapters: [fails, hangs], stateDir: dir });
  try {
    const a = await dirijen.sessions.create({ adapterId: 'fails', cwd: dir, onNoAnswer: 'deny' });
    const ta = await dirijen.sessions.prompt(a.id, 'hi');
    assert.equal(ta.stopReason, 'error');
    assert.equal((await dirijen.sessions.get(a.id)).state, 'errored');

    const b = await dirijen.sessions.create({ adapterId: 'hangs', cwd: dir, onNoAnswer: 'deny' });
    const pending = dirijen.sessions.prompt(b.id, 'hi');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await dirijen.sessions.interrupt(b.id);
    assert.equal((await pending).stopReason, 'cancelled', 'an interrupt beats a late error');
    assert.equal((await dirijen.sessions.get(b.id)).state, 'cancelled');
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});

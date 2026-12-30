/**
 * Queued prompts across a restart, a shutdown, and the races of a dispatch:
 * each one runs once or is reported as `prompt.dropped`, never both, and a
 * restart never runs one.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Turn } from '@dirijen/protocol';
import { createBus } from '../src/bus.ts';
import { createDirijen } from '../src/runtime.ts';
import { createMemoryPromptJournal } from '../src/sessions/session/prompt-journal.ts';
import { createPromptQueue, type QueuedDispatch } from '../src/sessions/session/queue.ts';
import { stallingAdapter } from './fixtures/stalling-adapter.ts';

const CRASH_CHILD = new URL('./fixtures/queue-crash-child.ts', import.meta.url).pathname;

const turnFor = (prompt: string): Turn => ({
  id: 'turn_1',
  sessionId: 's1',
  prompt,
  startedAt: 0,
  completedAt: null,
  stopReason: null,
  text: '',
});

async function withStateDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-queue-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function boot(dir: string, ran: string[] = []) {
  return createDirijen({ stateDir: dir, adapters: [stallingAdapter(ran)] });
}

test('a prompt queued in a killed host is reported once after restart and never run', async () => {
  await withStateDir(async (dir) => {
    const child = spawnSync(process.execPath, [CRASH_CHILD, dir, dir], { encoding: 'utf8' });
    assert.equal(child.signal, 'SIGKILL', child.stderr);

    for (let start = 0; start < 2; start += 1) {
      const ran: string[] = [];
      const dirijen = await boot(dir, ran);
      const [session] = await dirijen.sessions.list();
      assert.ok(session);
      const dropped = (await dirijen.events.history({ types: ['prompt.dropped'] })).map((item) => item.event);
      assert.deepEqual(dropped, [
        {
          type: 'prompt.dropped',
          sessionId: session.id,
          text: 'queued before the crash',
          reason: 'the runtime restarted',
          clientRequestId: 'req-queued',
        },
      ]);
      assert.deepEqual(ran, []);
      const notices = (await dirijen.sessions.messages(session.id))
        .filter((message) => message.role === 'system')
        .flatMap((message) => message.blocks);
      assert.deepEqual(notices, [
        {
          type: 'notice',
          level: 'warning',
          message: 'Queued prompt was not run (the runtime restarted):\nqueued before the crash',
        },
      ]);
      await dirijen.close();
    }
  });
});

test('a graceful shutdown reports queued prompts itself, so the next start says nothing more', async () => {
  await withStateDir(async (dir) => {
    const ran: string[] = [];
    const first = await boot(dir, ran);
    const session = await first.sessions.create({ adapterId: 'stalling', cwd: dir, onNoAnswer: 'deny' });
    await first.sessions.prompt(session.id, 'running', { await: false });
    const queued = assert.rejects(first.sessions.prompt(session.id, 'waiting', { onBusy: 'queue' }));
    await new Promise((resolve) => setImmediate(resolve));
    await first.close();
    await queued;

    const second = await boot(dir, ran);
    const dropped = (await second.events.history({ types: ['prompt.dropped'] })).map((item) => item.event);
    assert.equal(dropped.length, 1);
    assert.deepEqual(ran, ['running']);
    await second.close();
  });
});

test('a dispatch that loses the session to another turn stays queued and runs after it', async () => {
  const bus = createBus({ now: () => 0 });
  const journal = createMemoryPromptJournal();
  let busy = false;
  const queue = createPromptQueue(bus, { journal, isBusy: () => busy });
  const pending = queue.enqueue('s1', 'queued', {});

  queue.drain('s1', async () => {
    busy = true;
    throw new Error('a turn is running');
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(journal.list().length, 1);
  assert.equal(bus.history({ types: ['prompt.dropped'] }).length, 0);

  busy = false;
  queue.drain('s1', async (text, _opts, queued) => {
    queued.started();
    return turnFor(text);
  });
  assert.equal((await pending).prompt, 'queued');
  assert.deepEqual(journal.list(), []);
  bus.close();
});

test('a turn that settles while the head is being validated gets the head retried', async () => {
  const bus = createBus({ now: () => 0 });
  const queue = createPromptQueue(bus);
  const pending = queue.enqueue('s1', 'queued', {});
  let attempts = 0;
  const dispatch = async (text: string, _opts: unknown, queued: QueuedDispatch): Promise<Turn> => {
    attempts += 1;
    if (attempts === 1) {
      queue.drain('s1', dispatch);
      throw new Error('a turn was running');
    }
    queued.started();
    return turnFor(text);
  };
  queue.drain('s1', dispatch);
  assert.equal((await pending).prompt, 'queued');
  assert.equal(attempts, 2);
  bus.close();
});

test('closing a session while its head is being validated stops the dispatch', async () => {
  const bus = createBus({ now: () => 0 });
  const journal = createMemoryPromptJournal();
  const queue = createPromptQueue(bus, { journal });
  const pending = assert.rejects(queue.enqueue('s1', 'queued', {}), /session closed/);
  let release = (): void => {};
  let started = false;
  queue.drain('s1', async (text, _opts, queued) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    queued.assertLive();
    started = true;
    return turnFor(text);
  });
  queue.rejectSession('s1', 'session closed');
  release();
  await pending;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, false);
  assert.equal(bus.history({ types: ['prompt.dropped'] }).length, 1);
  assert.deepEqual(journal.list(), []);
  bus.close();
});

test('a prompt that cannot be journaled is refused and never announced', async () => {
  const bus = createBus({ now: () => 0 });
  const queue = createPromptQueue(bus, {
    journal: {
      ...createMemoryPromptJournal(),
      add() {
        throw new Error('disk full');
      },
    },
  });
  await assert.rejects(queue.enqueue('s1', 'queued', {}), /disk full/);
  assert.equal(bus.history().length, 0);
  bus.close();
});

test('a failing journal delete is reported and never strands the started turn', async () => {
  const bus = createBus({ now: () => 0 });
  const warnings: string[] = [];
  const queue = createPromptQueue(bus, {
    warn: (message) => warnings.push(message),
    journal: {
      ...createMemoryPromptJournal(),
      remove() {
        throw new Error('database is locked');
      },
    },
  });
  const pending = queue.enqueue('s1', 'queued', {});
  queue.drain('s1', async (text, _opts, queued) => {
    queued.started();
    return turnFor(text);
  });
  assert.equal((await pending).prompt, 'queued');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /database is locked/);
  bus.close();
});

test('recovery leaves prompts this process holds and silently forgets deleted sessions', async () => {
  const bus = createBus({ now: () => 0 });
  const journal = createMemoryPromptJournal();
  journal.add({ sessionId: 'gone', text: 'orphan' });
  const queue = createPromptQueue(bus, { journal });
  const held = assert.rejects(queue.enqueue('s1', 'held', {}));
  queue.recover((sessionId) => sessionId === 's1');
  assert.equal(bus.history({ types: ['prompt.dropped'] }).length, 0);
  assert.deepEqual(
    journal.list().map((entry) => entry.text),
    ['held'],
  );
  queue.rejectAll('test cleanup');
  await held;
  bus.close();
});

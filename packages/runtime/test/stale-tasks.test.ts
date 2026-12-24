/**
 * Stale background tasks: a task block left at `running` whose finish will
 * never arrive (hard interrupt, harness death, a previous runtime that was
 * killed). Core owns the reconciliation at every layer:
 *   - an ABNORMAL turn end closes the turn's open tasks as cancelled (and
 *     in-flight tool calls as declined); a normal end leaves them open — they
 *     may finish in a later turn;
 *   - `stopTask` with no live session to ask marks the stranded task
 *     cancelled instead of refusing forever;
 *   - startup recovery closes whatever a previous process left open.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Dirijen } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';

type Mode = 'normal' | 'abort-yield' | 'abort-throw' | 'throw';

/**
 * A run-only fake (no long-lived handle, no `tasks` capability declared):
 * every turn starts one background task, then behaves per `mode`.
 */
function harness(mode: Mode) {
  return defineAdapter({
    id: 'stale-fake',
    name: 'Stale Fake',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true },
    probe: async () => ({
      installed: true,
      binary: 'stale-fake',
      version: '1',
      auth: { state: 'unknown' },
    }),
    async *run(options) {
      yield { type: 'tool.call', id: 'tc1', name: 'shell', kind: 'execute' };
      yield { type: 'tool.progress', id: 'tc1', output: 'partial\n' };
      yield { type: 'task.started', taskId: 'bg1', title: 'sleep 30 && echo done', kind: 'shell' };
      yield { type: 'task.updated', taskId: 'bg1', output: 'started\n' };
      if (mode === 'throw') throw new Error('harness exploded');
      if (mode === 'abort-yield' || mode === 'abort-throw') {
        const signal = options.signal;
        if (signal === undefined) throw new Error('core must pass a turn signal');
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        if (mode === 'abort-throw') throw new Error('process died');
        yield { type: 'turn.completed', stopReason: 'cancelled' };
        return;
      }
      yield { type: 'text.delta', text: 'done for now' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
}

async function world(mode: Mode): Promise<{ d: Dirijen; dir: string; stateDir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-stale-tasks-'));
  const stateDir = join(dir, 'state');
  const d = await createDirijen({ stateDir, adapters: [harness(mode)] });
  return { d, dir, stateDir };
}

async function taskBlock(d: Dirijen, sessionId: string) {
  const blocks = (await d.sessions.messages(sessionId)).flatMap((m) => m.blocks);
  return blocks.find((b) => b.type === 'task');
}

async function toolBlock(d: Dirijen, sessionId: string) {
  const blocks = (await d.sessions.messages(sessionId)).flatMap((m) => m.blocks);
  return blocks.find((b) => b.type === 'tool_call' && b.id === 'tc1');
}

async function notices(d: Dirijen, sessionId: string): Promise<string[]> {
  const blocks = (await d.sessions.messages(sessionId)).flatMap((m) => m.blocks);
  return blocks.filter((b) => b.type === 'notice').map((b) => (b.type === 'notice' ? b.message : ''));
}

async function until(predicate: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('a normally finished turn leaves a still-running background task open', async () => {
  const { d, dir } = await world('normal');
  try {
    const session = await d.sessions.create({
      adapterId: 'stale-fake',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    await d.sessions.prompt(session.id, 'start it');
    const task = await taskBlock(d, session.id);
    assert.equal(
      task?.type === 'task' ? task.status : undefined,
      'running',
      'a normal end must not cancel a task that may finish later',
    );
    const tool = await toolBlock(d, session.id);
    assert.equal(
      tool?.type === 'tool_call' ? tool.status : undefined,
      'in_progress',
      'a normal end leaves an in-flight tool call for a later turn',
    );
    assert.deepEqual(await notices(d, session.id), []);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('stopTask marks a stranded task cancelled when no live session can stop it', async () => {
  const { d, dir } = await world('normal');
  try {
    const session = await d.sessions.create({
      adapterId: 'stale-fake',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    await d.sessions.prompt(session.id, 'start it');

    // This adapter declares no tasks capability and has no live handle, yet
    // the stranded block can still be reconciled: the finish was lost, and
    // the transcript must not refuse forever.
    await d.sessions.stopTask(session.id, 'bg1');

    const task = await taskBlock(d, session.id);
    assert.equal(task?.type === 'task' ? task.status : undefined, 'cancelled');
    assert.ok(
      (await notices(d, session.id)).some((n) => n.includes("background task 'bg1' marked cancelled")),
      'the reconciliation says why the task was closed',
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('stopTask on a task that is not running still refuses', async () => {
  const { d, dir } = await world('normal');
  try {
    const session = await d.sessions.create({
      adapterId: 'stale-fake',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    await d.sessions.prompt(session.id, 'start it');
    await assert.rejects(
      d.sessions.stopTask(session.id, 'nope'),
      (e: unknown) => (e as { code?: string }).code === 'INVALID_STATE',
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

for (const mode of ['abort-yield', 'abort-throw'] as const) {
  test(`a hard interrupt closes the turn's still-running tasks as cancelled (${mode})`, async () => {
    const { d, dir } = await world(mode);
    try {
      const session = await d.sessions.create({
        adapterId: 'stale-fake',
        cwd: '/workspace',
        onNoAnswer: 'deny',
      });
      const running = d.sessions.prompt(session.id, 'start it');
      running.catch(() => undefined);
      await until(
        async () =>
          (await d.events.agentHistory({ sessionId: session.id, types: ['task.updated'] })).length === 1,
        'the task to start',
      );

      await d.sessions.interrupt(session.id);
      await running;

      const task = await taskBlock(d, session.id);
      assert.equal(
        task?.type === 'task' ? task.status : undefined,
        'cancelled',
        'no stranded running block after a hard interrupt',
      );
      const tool = await toolBlock(d, session.id);
      assert.equal(
        tool?.type === 'tool_call' ? tool.status : undefined,
        'declined',
        'no stranded in-progress tool call after a hard interrupt',
      );
      assert.ok(
        (await notices(d, session.id)).some(
          (n) => n.includes('still running') && n.includes('marked cancelled'),
        ),
        'the turn says it closed the task',
      );
    } finally {
      await d.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test('a harness that throws mid-turn closes its still-running tasks as cancelled', async () => {
  const { d, dir } = await world('throw');
  try {
    const session = await d.sessions.create({
      adapterId: 'stale-fake',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    const turn = await d.sessions.prompt(session.id, 'start it');
    assert.equal(turn.stopReason, 'error');
    const task = await taskBlock(d, session.id);
    assert.equal(task?.type === 'task' ? task.status : undefined, 'cancelled');
    const tool = await toolBlock(d, session.id);
    assert.equal(tool?.type === 'tool_call' ? tool.status : undefined, 'declined');
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('startup recovery marks tasks left running by a previous runtime as cancelled, once', async () => {
  const { d, dir, stateDir } = await world('normal');
  let sessionId = '';
  try {
    const session = await d.sessions.create({
      adapterId: 'stale-fake',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    sessionId = session.id;
    await d.sessions.prompt(session.id, 'start it');
    assert.equal((await taskBlock(d, session.id))?.status, 'running', 'stranded by the coming shutdown');
  } finally {
    await d.close();
  }

  try {
    const reopened = await createDirijen({ stateDir, adapters: [harness('normal')] });
    try {
      const task = await taskBlock(reopened, sessionId);
      assert.equal(
        task?.type === 'task' ? task.status : undefined,
        'cancelled',
        'the previous runtime left it running; startup closed it',
      );
      const tool = await toolBlock(reopened, sessionId);
      assert.equal(
        tool?.type === 'tool_call' ? tool.status : undefined,
        'declined',
        'startup closed the in-progress tool call left by the previous runtime',
      );
      assert.ok(
        (await notices(reopened, sessionId)).some((n) => n.includes('previous runtime stopped')),
        'the startup notice says why',
      );
    } finally {
      await reopened.close();
    }

    // Idempotent: a third boot finds nothing open and publishes nothing more.
    const third = await createDirijen({ stateDir, adapters: [harness('normal')] });
    try {
      const startupNotices = (await notices(third, sessionId)).filter((n) =>
        n.includes('previous runtime stopped'),
      );
      assert.equal(startupNotices.length, 1);
    } finally {
      await third.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stopTask closes every running copy when the log holds duplicate starts for the same taskId', async () => {
  const { d, dir } = await world('normal');
  try {
    const session = await d.sessions.create({
      adapterId: 'stale-fake',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    // Two normal turns both emit task.started for `bg1` without finishing it.
    await d.sessions.prompt(session.id, 'first');
    await d.sessions.prompt(session.id, 'second');

    await d.sessions.stopTask(session.id, 'bg1');

    const tasks = (await d.sessions.messages(session.id))
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'task');
    assert.equal(tasks.length, 2);
    assert.deepEqual(
      tasks.map((t) => (t.type === 'task' ? t.status : undefined)),
      ['cancelled', 'cancelled'],
      'one finish must close every open block with that id, never stranding the first',
    );
    // A second stopTask must now refuse cleanly (no running block remains).
    await assert.rejects(
      d.sessions.stopTask(session.id, 'bg1'),
      (e: unknown) => (e as { code?: string }).code === 'INVALID_STATE',
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

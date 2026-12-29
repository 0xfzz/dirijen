/**
 * Delivery and durability regressions (plan findings F-01 to F-07).
 *
 * Each case drives a real runtime and coordination service over a scripted fake
 * harness. They failed on the tree before the dispatcher existed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CoordError, type CoordMessage } from '../src/index.ts';
import { sleep, until, withWorld } from './world.ts';

const ask = (to: string, body = 'which one?') => ({ to, kind: 'question', body });

test('F-01 a reply to a non-blocking ask wakes the asker with the answer', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    const child = await w.spawn('slow', { rootId: coord.rootId, parentId: coord.id });
    const question = (await w.call(
      child.sessionId as string,
      'messages.send',
      ask('parent'),
    )) as CoordMessage;
    await until('child turn ends', () => w.promptsFor('slow').length === 1 && true);
    await sleep(500);
    const before = w.promptsFor('slow').length;
    await w.call(session.id, 'messages.reply', { messageId: question.id, answer: 'B' });
    await until('asker receives the answer', () => w.promptsFor('slow').length === before + 1);
    assert.match(w.promptsFor('slow').at(-1)?.text ?? '', /B/);
  });
});

test('F-02 answered askers release their slots so a queued child starts', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    const askers: { q: CoordMessage }[] = [];
    for (let i = 0; i < 4; i += 1) {
      const child = await w.spawn('slow', { rootId: coord.rootId, parentId: coord.id });
      const q = (await w.call(child.sessionId as string, 'messages.send', ask('parent'))) as CoordMessage;
      askers.push({ q });
    }
    const fifth = await w.spawn('ok', { rootId: coord.rootId, parentId: coord.id });
    assert.equal((await w.get(fifth.id)).state, 'queued');
    await sleep(600);
    for (const { q } of askers) await w.call(session.id, 'messages.reply', { messageId: q.id, answer: 'go' });
    await until('fifth child leaves the queue', async () => (await w.get(fifth.id)).state !== 'queued');
  });
});

test('F-03 a child lost to a restart tells its parent and runs onSettled', async () => {
  const settled: string[] = [];
  await withWorld(
    {
      hooks: {
        onSettled: async ({ participant }) => {
          settled.push(participant.id);
        },
      },
    },
    async (w) => {
      const { coord } = await w.origin();
      const child = await w.spawn('ok', {
        rootId: coord.rootId,
        parentId: coord.id,
        autoSettle: 'explicit_only',
      });
      await until('child finished its turn', async () => (await w.get(child.id)).state === 'waiting');
      // A crash mid-turn leaves the stored row `running` while the process (and
      // its session) is gone; model that by rewinding the row.
      w.service.store.putParticipant({ ...(await w.get(child.id)), state: 'running' });
      const service = await w.restart();
      const after = await w.get(child.id);
      assert.equal(after.state, 'failed');
      assert.equal(after.error, 'host_restarted');
      assert.ok(settled.includes(child.id), 'onSettled ran for the lost child');
      const notices = await service.mailbox.inbox({ to: coord.address, kind: ['notice', 'report'] });
      assert.ok(
        notices.some((m) => m.body.includes('host_restarted')),
        'parent has a message naming the restart',
      );
    },
  );
});

test('F-04 a wake that was pending at shutdown is delivered after restart', async () => {
  await withWorld({ service: { wakeDebounceMs: 60_000 } }, async (w) => {
    const { coord } = await w.origin();
    const child = await w.spawn('ok', {
      rootId: coord.rootId,
      parentId: coord.id,
      autoSettle: 'explicit_only',
    });
    await sleep(200);
    await w.service.mailbox.send({
      from: child.address,
      to: coord.address,
      kind: 'question',
      body: 'still there?',
    });
    w.prompts.length = 0;
    await w.restart();
    await until('question woke the coordinator after restart', () =>
      w.prompts.some((p) => p.text.includes('still there?')),
    );
  });
});

test('F-05 in-process send wakes the recipient and rejects unknown recipients', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const child = await w.spawn('ok', {
      rootId: coord.rootId,
      parentId: coord.id,
      autoSettle: 'explicit_only',
    });
    await sleep(200);
    w.prompts.length = 0;
    await w.service.mailbox.send({
      from: coord.address,
      to: child.address,
      kind: 'instruction',
      body: 'continue please',
    });
    await until('instruction woke the child', () =>
      w.prompts.some((p) => p.text.includes('continue please')),
    );
    await assert.rejects(
      w.service.mailbox.send({
        from: coord.address,
        to: 'agent:does-not-exist' as typeof coord.address,
        kind: 'instruction',
        body: 'hi',
      }),
      (error: unknown) => error instanceof CoordError,
    );
  });
});

test('F-06 a question to a failed participant is undeliverable and the sender is told', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    const child = await w.spawn('err', { rootId: coord.rootId, parentId: coord.id });
    await until('child failed', async () => (await w.get(child.id)).state === 'failed');
    const q = (await w.call(session.id, 'messages.send', {
      to: child.address,
      kind: 'question',
      body: 'why?',
    })) as CoordMessage;
    await until(
      'question marked undeliverable',
      async () => (await w.service.mailbox.get(q.id))?.status === 'expired',
    );
    const told = await w.service.mailbox.inbox({ to: coord.address, kind: ['notice'] });
    assert.ok(
      told.some((m) => m.body.includes(q.id)),
      'sender received a notice naming the message',
    );
  });
});

test('F-07 waitForMessage without afterSeq ignores messages already delivered', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const child = await w.spawn('ok', {
      rootId: coord.rootId,
      parentId: coord.id,
      autoSettle: 'explicit_only',
    });
    await w.service.mailbox.send({
      from: child.address,
      to: coord.address,
      kind: 'progress',
      body: 'old news',
    });
    await w.service.mailbox.inbox({ to: coord.address, markDelivered: true });
    const again = await w.service.mailbox.waitForMessage({ to: coord.address, timeoutMs: 200 });
    assert.equal(again, null);
  });
});

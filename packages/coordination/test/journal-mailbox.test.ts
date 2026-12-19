import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { newMessageId } from '../src/ids.ts';
import { createJournal } from '../src/journal.ts';
import { createMailbox } from '../src/mailbox.ts';
import { openCoordStore } from '../src/store.ts';
import { type Address, CoordError, type MessageId, type ParticipantId } from '../src/types.ts';

async function withService<T>(
  fn: (ctx: {
    store: ReturnType<typeof openCoordStore>;
    journal: ReturnType<typeof createJournal>;
    mailbox: ReturnType<typeof createMailbox>;
    now: () => number;
    setNow: (value: number) => void;
  }) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-coord-mailbox-'));
  const store = openCoordStore({ path: join(dir, 'dirijen.db') });
  let clock = 10_000;
  const now = (): number => clock;
  const journal = createJournal({ store, now });
  const mailbox = createMailbox({ store, journal, now });
  try {
    return await fn({
      store,
      journal,
      mailbox,
      now,
      setNow: (value) => {
        clock = value;
      },
    });
  } finally {
    journal.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const addr = (value: string): Address => value as Address;

test('journal: property — read from any cursor returns matching events in order', async () => {
  await withService(async ({ journal }) => {
    const events = [
      { type: 'message.sent', subjectId: 'a', data: { n: 1 } },
      { type: 'message.question', subjectId: 'b', data: { n: 2 } },
      { type: 'participant.spawned', subjectId: 'a', data: { n: 3 } },
      { type: 'message.sent', subjectId: 'b', data: { n: 4 } },
      { type: 'message.sent', subjectId: 'a', data: { n: 5 } },
    ];
    for (const event of events) await journal.append(event);
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 7 }),
        fc.option(fc.constantFrom('message.sent', 'message.question', 'participant.spawned'), {
          nil: undefined,
        }),
        async (afterSeq, type) => {
          const result = await journal.read({
            afterSeq,
            ...(type !== undefined ? { types: [type] } : {}),
          });
          const expected = events
            .map((event, index) => ({ ...event, seq: index + 1 }))
            .filter((event) => event.seq > afterSeq)
            .filter((event) => type === undefined || event.type === type);
          assert.deepEqual(
            result.events.map((event) => event.seq),
            expected.map((event) => event.seq),
          );
          assert.equal(result.headSeq, events.length);
          assert.equal(result.truncated, false);
        },
      ),
      { numRuns: 100 },
    );
  });
});

test('journal.wait: replays unseen events and wakes on concurrent append without polling', async () => {
  await withService(async ({ journal }) => {
    const first = await journal.append({
      type: 'message.sent',
      subjectId: 'agent:p_1',
      data: { n: 1 },
    });
    const replay = await journal.wait({
      afterSeq: 0,
      types: ['message.sent'],
      subjectId: 'agent:p_1',
      timeoutMs: 1000,
    });
    assert.equal(replay.settled, true);
    assert.equal(replay.events[0]?.seq, first.seq);

    const waiting = journal.wait({
      afterSeq: first.seq,
      types: ['message.question'],
      subjectId: 'agent:p_1',
      timeoutMs: 1000,
    });
    setTimeout(() => {
      void journal.append({
        type: 'message.sent',
        subjectId: 'agent:p_1',
        data: { n: 2 },
      });
      void journal.append({
        type: 'message.question',
        subjectId: 'agent:p_1',
        data: { n: 3 },
      });
    }, 5);
    const woken = await waiting;
    assert.equal(woken.settled, true);
    assert.equal(woken.events.length, 1);
    assert.equal(woken.events[0]?.type, 'message.question');
    assert.equal(woken.events[0]?.data['n'], 3);
  });
});

test('journal.wait: interruptTypes resolve on asks even under narrow type/subject filters', async () => {
  await withService(async ({ journal }) => {
    const root = 'p_root' as ParticipantId;
    const otherQuestion = await journal.append({
      type: 'message.question',
      rootId: 'p_other' as ParticipantId,
      subjectId: 'agent:other_parent',
      data: { n: 'other-root' },
    });
    const question = await journal.append({
      type: 'message.question',
      rootId: root,
      subjectId: 'agent:parent',
      data: { messageId: 'msg_q', question: 'Proceed?' },
    });
    const replayed = await journal.wait({
      afterSeq: 0,
      rootId: root,
      types: ['participant.settled'],
      subjectId: 'agent:child',
      interruptTypes: ['message.question', 'attention.escalated'],
      timeoutMs: 1000,
    });
    assert.equal(replayed.settled, true);
    assert.equal(replayed.events.length, 1);
    assert.equal(replayed.events[0]?.seq, question.seq);
    assert.notEqual(replayed.events[0]?.seq, otherQuestion.seq);

    const waiting = journal.wait({
      afterSeq: replayed.headSeq,
      rootId: root,
      types: ['participant.settled'],
      subjectId: 'agent:child',
      interruptTypes: ['message.question', 'attention.escalated'],
      timeoutMs: 1000,
    });
    setTimeout(() => {
      void journal.append({
        type: 'attention.escalated',
        rootId: root,
        subjectId: 'agent:child',
        data: { messageId: 'msg_esc' },
      });
    }, 5);
    const woken = await waiting;
    assert.equal(woken.settled, true);
    assert.equal(woken.events.length, 1);
    assert.equal(woken.events[0]?.type, 'attention.escalated');
  });
});

test('journal.wait: times out with settled=false and headSeq', async () => {
  await withService(async ({ journal }) => {
    const head = await journal.head();
    const result = await journal.wait({ afterSeq: head, timeoutMs: 10 });
    assert.equal(result.settled, false);
    assert.deepEqual(result.events, []);
    assert.equal(result.headSeq, head);
  });
});

test('mailbox: peer-to-peer messages, threads, inbox, and ask/reply correlation', async () => {
  await withService(async ({ mailbox }) => {
    const peerA = addr('agent:p_a');
    const peerB = addr('agent:p_b');
    const sent = await mailbox.send({
      from: peerA,
      to: peerB,
      kind: 'instruction',
      body: 'check the route table',
      threadId: 'thread-1',
    });
    assert.equal(sent.seq, 1);
    const inbox = await mailbox.inbox({ to: peerB, threadId: 'thread-1' });
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0]?.body, 'check the route table');

    const question = await mailbox.send({
      from: peerB,
      to: peerA,
      kind: 'question',
      body: 'Should cursors be opaque or signed?',
      options: ['opaque', 'signed'],
      threadId: 'thread-1',
    });
    const answer = await mailbox.reply(question.id, {
      answer: 'opaque',
      detail: 'Cursors contain only public ids.',
      from: peerA,
    });
    assert.equal(answer.kind, 'answer');
    assert.equal(answer.replyToId, question.id);
    assert.equal(answer.answer, 'opaque');
    assert.equal(answer.body, 'Cursors contain only public ids.');
    assert.equal((await mailbox.get(question.id))?.status, 'answered');

    await assert.rejects(
      () => mailbox.reply(question.id, { answer: 'signed', from: peerA }),
      (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
    );

    const delivered = await mailbox.waitForMessage({
      to: peerB,
      kind: ['answer'],
      replyToId: question.id,
      timeoutMs: 100,
    });
    assert.equal(delivered?.id, answer.id);
  });
});

test('mailbox: ask waits for a reply that arrives after registration (and replay if before)', async () => {
  await withService(async ({ mailbox }) => {
    const asker = addr('agent:p_child');
    const parent = addr('agent:p_parent');
    const question = await mailbox.send({
      from: asker,
      to: parent,
      kind: 'question',
      body: 'which branch?',
    });

    const waitPromise = mailbox.waitForMessage({
      to: asker,
      kind: ['answer'],
      replyToId: question.id,
      timeoutMs: 1000,
    });
    setTimeout(() => {
      void mailbox.reply(question.id, { answer: 'coordination-primitives', from: parent });
    }, 5);
    const answer = await waitPromise;
    assert.equal(answer?.answer, 'coordination-primitives');

    const secondQuestion = await mailbox.send({
      from: asker,
      to: parent,
      kind: 'question',
      body: 'already answered?',
    });
    await mailbox.reply(secondQuestion.id, { answer: 'yes', from: parent });
    const replayed = await mailbox.waitForMessage({
      to: asker,
      kind: ['answer'],
      replyToId: secondQuestion.id,
      timeoutMs: 100,
    });
    assert.equal(replayed?.answer, 'yes');
  });
});

test('mailbox: reply missing/expired behavior and expire event', async () => {
  await withService(async ({ mailbox, journal }) => {
    const from = addr('agent:p_1');
    const to = addr('agent:p_2');
    await assert.rejects(
      () => mailbox.reply(newMessageId() as MessageId, { answer: 'x' }),
      (error: unknown) => error instanceof CoordError && error.code === 'MESSAGE_NOT_FOUND',
    );
    const question = await mailbox.send({ from, to, kind: 'question', body: 'still there?' });
    await mailbox.expire(question.id);
    assert.equal((await mailbox.get(question.id))?.status, 'expired');
    const events = await journal.read({ types: ['message.expired'] });
    assert.equal(events.events.length, 1);
    await assert.rejects(
      () => mailbox.reply(question.id, { answer: 'late' }),
      (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
    );
  });
});

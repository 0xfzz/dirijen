import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamItem } from '@dirijen/protocol';
import { createCoordService, createWatch, type Participant, type ParticipantId } from '../src/index.ts';

const participant = (
  id: string,
  overrides: Partial<Participant> & Pick<Participant, 'state'>,
): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: 'root1' as ParticipantId,
  parentId: 'root1' as ParticipantId,
  depth: 1,
  role: 'worker',
  sessionId: null,
  adapterId: null,
  model: null,
  cwd: '/workspace',
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

test('settlement: cancel expires asks, emits cancelled+settled, hooks, and recurses cascading children', async () => {
  const hookCalls: string[] = [];
  const service = createCoordService({
    path: ':memory:',
    hooks: {
      onSettled: async ({ participant: p, source }) => {
        hookCalls.push(`onSettled:${p.id}:${source}`);
      },
      afterCancel: async ({ participant: p, reason }) => {
        hookCalls.push(`afterCancel:${p.id}:${reason ?? ''}`);
      },
    },
  });
  try {
    const blocker = participant('p_block', { state: 'running', sessionId: 's_block' });
    const child = participant('p_child', {
      state: 'waiting',
      parentId: blocker.id,
      sessionId: 's_child',
    });
    service.store.putParticipant(blocker);
    service.store.putParticipant(child);
    const client = participant('client', { state: 'waiting' });
    service.store.putParticipant(client);
    const sent = await service.mailbox.send({
      from: blocker.address,
      to: client.address,
      rootId: blocker.rootId,
      kind: 'question',
      body: 'Need input',
    });

    await service.participants.cancel(blocker.id, 'stop', { cascade: true });

    const afterBlocker = await service.participants.get(blocker.id);
    const afterChild = await service.participants.get(child.id);
    assert.equal(afterBlocker?.state, 'cancelled');
    assert.equal(afterBlocker?.error, 'stop');
    assert.equal(afterChild?.state, 'cancelled');
    assert.equal(afterChild?.error, 'stop');
    assert.equal(service.store.getMessage(sent.id)?.status, 'expired');

    const events = await service.journal.read({ rootId: blocker.rootId });
    const cancelled = events.events.filter((e) => e.type === 'participant.cancelled');
    const settled = events.events.filter((e) => e.type === 'participant.settled');
    assert.equal(cancelled.length, 2);
    assert.equal(settled.length, 2);
    assert.equal(cancelled.find((e) => e.subjectId === blocker.id)?.data['reason'], 'stop');
    assert.equal(cancelled.find((e) => e.subjectId === child.id)?.data['reason'], 'stop');
    for (const ev of settled) {
      assert.equal(ev.data['state'], 'cancelled');
      assert.equal(ev.data['outcome'], 'failed');
      assert.equal(ev.data['reason'], undefined);
    }
    assert.deepEqual(hookCalls, [
      'onSettled:p_block:cancel',
      'afterCancel:p_block:stop',
      'onSettled:p_child:cancel',
      'afterCancel:p_child:stop',
    ]);
  } finally {
    await service.close();
  }
});

test('settlement: fail and timeout share one pipeline with wake order, hooks, cascade, interrupt, and slot-free', async () => {
  for (const mode of ['fail', 'timeout'] as const) {
    const service = createCoordService({ path: ':memory:' });
    const hookCalls: string[] = [];
    const wakes: string[] = [];
    const slotFrees: string[] = [];
    const interrupts: string[] = [];
    const parent = participant('p_parent', {
      state: 'waiting',
      sessionId: 's_parent',
      parentId: null,
      role: 'coordinator',
    });
    const subject = participant('p_subject', {
      state: 'running',
      parentId: parent.id,
      sessionId: 's_subject',
    });
    const child = participant('p_child', {
      state: 'running',
      parentId: subject.id,
      sessionId: 's_child',
    });
    const watch = createWatch({
      store: service.store,
      journal: service.journal,
      mailbox: service.mailbox,
      now: () => 700,
      dirijen: {
        sessions: {
          interrupt: async (sessionId: string) => {
            interrupts.push(sessionId);
          },
        },
      } as never,
      hooks: {
        onSettled: async ({ participant: p, source }) => {
          hookCalls.push(`onSettled:${p.id}:${source}`);
        },
      },
      parentWake: {
        wakeForMessage: () => {},
        wakeForParticipant: (p, line, seq) => {
          wakes.push(`${p.id}|${line}|${seq ?? ''}`);
        },
        markObserved: () => {},
        close: async () => {},
      },
      onSlotFreed: async (rootId) => {
        slotFrees.push(rootId);
      },
    });
    try {
      service.store.putParticipant(parent);
      service.store.putParticipant(subject);
      service.store.putParticipant(child);

      const settled =
        mode === 'fail'
          ? await watch.markFailed(subject.id, 'boom')
          : await watch.markFailed(subject.id, 'turn_timeout', 'turn_timeout');
      assert.ok(settled !== null);
      assert.equal(settled.state, 'failed');
      assert.equal(settled.error, mode === 'fail' ? 'boom' : 'turn_timeout');
      assert.equal(service.store.getParticipant(child.id)?.state, 'cancelled');
      assert.equal(service.store.getParticipant(child.id)?.error, 'parent_failed');
      assert.deepEqual(interrupts, ['s_child']);
      assert.deepEqual(slotFrees, [subject.rootId]);
      assert.deepEqual(hookCalls, [
        `onSettled:${subject.id}:${mode === 'fail' ? 'error' : 'timeout'}`,
        'onSettled:p_child:error',
      ]);
      assert.equal(wakes.length, 1);
      assert.ok(wakes[0]?.startsWith(`${parent.id}|- p_subject (worker) failed: `));

      const events = await service.journal.read({ rootId: subject.rootId });
      const types = events.events.map((e) => e.type);
      assert.deepEqual(types, [
        'participant.turn.failed',
        'participant.settled',
        'participant.cancelled',
        'participant.settled',
      ]);
      const failedEvent = events.events[0];
      const settledEvent = events.events[1];
      assert.equal(failedEvent?.data['message'], mode === 'fail' ? 'boom' : 'turn_timeout');
      if (mode === 'fail') {
        assert.equal(failedEvent?.data['reason'], undefined);
        assert.equal(settledEvent?.data['summary'], 'boom');
        assert.equal(settledEvent?.data['reason'], undefined);
      } else {
        assert.equal(failedEvent?.data['reason'], 'turn_timeout');
        assert.equal(settledEvent?.data['reason'], 'turn_timeout');
      }
      assert.equal(events.events[2]?.data['reason'], 'parent_failed');
      assert.equal(events.events[3]?.data['reason'], 'parent_failed');
      assert.ok(wakes[0]?.endsWith(`|${settledEvent?.seq ?? ''}`));
    } finally {
      await watch.close();
      await service.close();
    }
  }
});

test('settlement: dependency failure delegates through shared pipeline for cancel and fail policies', async () => {
  const hookCalls: string[] = [];
  const service = createCoordService({
    path: ':memory:',
    hooks: {
      onSettled: async ({ participant: p, source }) => {
        hookCalls.push(`${p.id}:${source}`);
      },
    },
  });
  try {
    const root = participant('root1', { state: 'running', parentId: null, role: 'coordinator' });
    const blocker = participant('p_blocker', { state: 'running', parentId: root.id });
    const depCancel = participant('p_dep_cancel', {
      state: 'queued',
      parentId: root.id,
      role: 'worker',
      dependsOn: [blocker.id],
      onDepFailure: 'cancel',
    });
    const depFail = participant('p_dep_fail', {
      state: 'queued',
      parentId: root.id,
      role: 'worker',
      dependsOn: [blocker.id],
    });
    service.store.putParticipant(root);
    service.store.putParticipant(blocker);
    service.store.putParticipant(depCancel);
    service.store.putParticipant(depFail);
    service.store.setQueuedBrief(depCancel.id, { brief: 'x', timeoutMs: 1000 });
    service.store.setQueuedBrief(depFail.id, { brief: 'y', timeoutMs: 1000 });

    await service.participants.cancel(blocker.id, 'stop');

    const afterCancel = await service.participants.get(depCancel.id);
    const afterFail = await service.participants.get(depFail.id);
    assert.equal(afterCancel?.state, 'cancelled');
    assert.equal(afterCancel?.error, 'dependency_failed');
    assert.equal(afterFail?.state, 'failed');
    assert.equal(afterFail?.error, 'dependency_failed');
    assert.equal(service.store.getQueuedBrief(depCancel.id), null);
    assert.equal(service.store.getQueuedBrief(depFail.id), null);

    const events = (await service.journal.read({ rootId: root.id })).events;
    const depCancelEvents = events.filter((e) => e.subjectId === depCancel.id);
    assert.deepEqual(
      depCancelEvents.map((e) => e.type),
      ['participant.cancelled', 'participant.settled'],
    );
    assert.equal(depCancelEvents[0]?.data['reason'], 'dependency_failed');
    assert.equal(depCancelEvents[1]?.data['reason'], 'dependency_failed');
    const depFailEvents = events.filter((e) => e.subjectId === depFail.id);
    assert.deepEqual(
      depFailEvents.map((e) => e.type),
      ['participant.settled'],
    );
    assert.equal(depFailEvents[0]?.data['reason'], 'dependency_failed');
    assert.equal(depFailEvents[0]?.data['state'], 'failed');
    assert.ok(hookCalls.includes(`${depCancel.id}:cancel`));
    assert.ok(hookCalls.includes(`${depFail.id}:error`));
  } finally {
    await service.close();
  }
});

test('settlement: boot crash reconciliation emits settled, runs onSettled and does not cascade', async () => {
  const hookCalls: string[] = [];
  const fakeDirijen = {
    sessions: {
      get: async () => {
        throw new Error('session gone');
      },
    },
    events: {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => ({ done: true as const, value: undefined }),
        }),
      }),
    },
  };
  const service = createCoordService({
    path: ':memory:',
    dirijen: fakeDirijen as never,
    hooks: {
      onSettled: async ({ participant: p, source }) => {
        hookCalls.push(`${p.id}:${source}`);
      },
    },
  });
  try {
    const root = participant('root1', { state: 'running', parentId: null, role: 'coordinator' });
    const subject = participant('p_boot', { state: 'running', parentId: root.id, sessionId: 's_boot' });
    const child = participant('p_child', { state: 'running', parentId: subject.id, sessionId: null });
    service.store.putParticipant(root);
    service.store.putParticipant(subject);
    service.store.putParticipant(child);
    const client = participant('client', { state: 'waiting' });
    service.store.putParticipant(client);
    const sent = await service.mailbox.send({
      from: subject.address,
      to: client.address,
      rootId: subject.rootId,
      kind: 'question',
      body: 'Pending ask',
    });

    await service.reconcileOnBoot();

    const after = await service.participants.get(subject.id);
    assert.equal(after?.state, 'failed');
    assert.equal(after?.error, 'host_restarted');
    assert.equal((await service.participants.get(child.id))?.state, 'running');
    assert.equal(service.store.getMessage(sent.id)?.status, 'expired');
    const events = (await service.journal.read({ rootId: subject.rootId })).events.filter(
      (e) => e.subjectId === subject.id,
    );
    assert.deepEqual(
      events.map((e) => e.type),
      ['participant.settled'],
    );
    assert.equal(events[0]?.data['error'], 'host_restarted');
    assert.equal(events[0]?.data['state'], 'failed');
    // A child lost to a restart is a settlement like any other: hooks run.
    assert.deepEqual(hookCalls, ['p_boot:error']);
  } finally {
    await service.close();
  }
});

test('settlement: waiting session.deleted stream event cancels via shared pipeline and frees slot', async () => {
  const hookCalls: string[] = [];
  const queue: StreamItem[] = [];
  const waiter: { wake: (() => void) | null } = { wake: null };
  let closed = false;
  const fakeDirijen = {
    events: {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async (): Promise<IteratorResult<StreamItem>> => {
            if (closed) return { done: true, value: undefined };
            if (queue.length === 0) {
              await new Promise<void>((resolve) => {
                waiter.wake = resolve;
              });
            }
            if (closed) return { done: true, value: undefined };
            return { done: false, value: queue.shift()! };
          },
          return: async (): Promise<IteratorResult<StreamItem>> => {
            closed = true;
            waiter.wake?.();
            return { done: true, value: undefined };
          },
        }),
      }),
    },
  };
  const service = createCoordService({
    path: ':memory:',
    dirijen: fakeDirijen as never,
    hooks: {
      onSettled: async ({ participant: p, source }) => {
        hookCalls.push(`${p.id}:${source}`);
      },
    },
  });
  try {
    const root = participant('root1', { state: 'running', parentId: null, role: 'coordinator' });
    const waiting = participant('p_wait', { state: 'waiting', parentId: root.id, sessionId: 's_wait' });
    service.store.putParticipant(root);
    service.store.putParticipant(waiting);
    const client = participant('client', { state: 'waiting' });
    service.store.putParticipant(client);
    const sent = await service.mailbox.send({
      from: waiting.address,
      to: client.address,
      rootId: waiting.rootId,
      kind: 'question',
      body: 'Waiting ask',
    });

    await service.watch.watch(waiting.id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    queue.push({
      stream: 'runtime',
      seq: 1,
      at: 1,
      sessionId: 's_wait',
      event: { type: 'session.deleted', sessionId: 's_wait' },
    });
    waiter.wake?.();

    const waited = await service.journal.wait({
      afterSeq: 0,
      rootId: waiting.rootId,
      types: ['participant.settled'],
      subjectId: waiting.id,
      timeoutMs: 2000,
    });
    assert.equal(waited.settled, true);
    const after = await service.participants.get(waiting.id);
    assert.equal(after?.state, 'cancelled');
    assert.equal(after?.error, 'session_deleted');
    assert.equal(service.store.getMessage(sent.id)?.status, 'expired');
    assert.deepEqual(hookCalls, [`${waiting.id}:cancel`]);
    const events = (await service.journal.read({ rootId: waiting.rootId })).events.filter(
      (e) => e.subjectId === waiting.id,
    );
    assert.deepEqual(
      events.map((e) => e.type),
      ['participant.cancelled', 'participant.settled'],
    );
    assert.equal(events[0]?.data['reason'], 'session_deleted');
    assert.equal(events[1]?.data['reason'], 'session_deleted');
    assert.equal(events[1]?.data['outcome'], 'failed');
  } finally {
    await service.close();
  }
});

test('settlement: explicit report failure cascades child and wakes parent', async () => {
  const hookCalls: string[] = [];
  const wakes: string[] = [];
  const service = createCoordService({ path: ':memory:' });
  const parent = participant('p_parent', {
    state: 'waiting',
    parentId: null,
    role: 'coordinator',
    sessionId: 's_parent',
  });
  const subject = participant('p_subject', {
    state: 'running',
    parentId: parent.id,
    sessionId: 's_subject',
  });
  const child = participant('p_child', {
    state: 'running',
    parentId: subject.id,
    sessionId: 's_child',
  });
  const watch = createWatch({
    store: service.store,
    journal: service.journal,
    mailbox: service.mailbox,
    hooks: {
      onSettled: async ({ participant: p, source }) => {
        hookCalls.push(`${p.id}:${source}`);
      },
    },
    parentWake: {
      wakeForMessage: () => {},
      wakeForParticipant: (p, line, seq) => {
        wakes.push(`${p.id}|${line}|${seq ?? ''}`);
      },
      markObserved: () => {},
      close: async () => {},
    },
  });
  try {
    service.store.putParticipant(parent);
    service.store.putParticipant(subject);
    service.store.putParticipant(child);
    const reported = await watch.recordReport({
      participantId: subject.id,
      outcome: 'failed',
      summary: 'tests failed',
    });
    assert.equal(reported.state, 'failed');
    assert.equal(reported.reportSource, 'explicit_cli');
    assert.equal(reported.report?.summary, 'tests failed');
    assert.equal(service.store.getParticipant(child.id)?.state, 'cancelled');
    assert.deepEqual(hookCalls, [`${subject.id}:explicit_cli`, 'p_child:error']);
    assert.equal(wakes.length, 1);
    assert.ok(wakes[0]?.startsWith(`${parent.id}|- p_subject (worker) failed: tests failed|`));
    const events = (await service.journal.read({ rootId: subject.rootId })).events;
    assert.deepEqual(
      events.map((e) => e.type),
      ['participant.settled', 'participant.cancelled', 'participant.settled'],
    );
    assert.equal(events[0]?.data['source'], 'explicit_cli');
    assert.equal(events[0]?.data['outcome'], 'failed');
  } finally {
    await watch.close();
    await service.close();
  }
});

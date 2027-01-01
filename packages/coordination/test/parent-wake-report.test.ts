/**
 * A child that reports sends mail first and settles second. Both announce the
 * same result, so the coordinator must be woken at most once for it, and not at
 * all when `wait` already returned the settlement.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type FakeModel, sleep, until, type World, withWorld } from './world.ts';

/** Turns the coordinator session (model `ok`) received about the child's result. */
const wakes = (w: World, model: FakeModel = 'ok'): number =>
  w.promptsFor(model).filter((p) => p.text.includes('hello-result')).length;

async function reportingChild(w: World, model: FakeModel = 'ok') {
  const { session, coord } = await w.origin(model);
  const child = await w.spawn('hold', { rootId: coord.rootId, parentId: coord.id });
  const report = () =>
    w.call(child.sessionId as string, 'participants.report', {
      outcome: 'succeeded',
      summary: 'hello-result',
    });
  return { session, coord, child, report };
}

test('a result the coordinator already got from wait does not wake it again', async () => {
  await withWorld({}, async (w) => {
    const { session, coord, report } = await reportingChild(w);
    const waiting = w.call(session.id, 'wait', {
      afterSeq: w.service.store.headSeq(),
      rootId: coord.rootId,
      types: ['participant.settled'],
      mode: 'any',
      timeoutMs: 3000,
    }) as Promise<{ events: unknown[] }>;

    await report();
    assert.equal((await waiting).events.length, 1);
    await sleep(300);

    assert.equal(wakes(w), 0);
    assert.equal(w.service.store.listDeliveries({ states: ['pending', 'sending'] }).length, 0);
    w.release();
  });
});

test('a result the coordinator never read wakes it exactly once', async () => {
  await withWorld({}, async (w) => {
    const { report } = await reportingChild(w);
    await report();
    await until('coordinator is woken', () => wakes(w) === 1);
    await sleep(300);
    assert.equal(wakes(w), 1);
    w.release();
  });
});

/** A coordinator still working on a turn when the child settles. */
async function busyCoordinator(w: World) {
  const setup = await reportingChild(w, 'hold');
  await w.dirijen.sessions.prompt(setup.session.id, 'keep working', { await: false });
  await until('coordinator is mid-turn', () =>
    w.promptsFor('hold').some((p) => p.text.includes('keep working')),
  );
  return setup;
}

test('a result read by a later wait in the same turn does not wake the coordinator', async () => {
  await withWorld({}, async (w) => {
    const { session, coord, report } = await busyCoordinator(w);
    const afterSeq = w.service.store.headSeq();
    await report();
    await sleep(200);

    const read = (await w.call(session.id, 'wait', {
      afterSeq,
      rootId: coord.rootId,
      types: ['participant.settled'],
      timeoutMs: 1000,
    })) as { events: unknown[] };
    assert.equal(read.events.length, 1);
    await sleep(200);
    w.release();
    await sleep(300);

    assert.equal(wakes(w, 'hold'), 0);
    assert.equal(w.service.store.listDeliveries({ states: ['pending', 'sending'] }).length, 0);
  });
});

test('a result nobody read is sent once the busy coordinator finishes', async () => {
  await withWorld({}, async (w) => {
    const { report } = await busyCoordinator(w);
    await report();
    await sleep(200);
    // Held, not queued behind the running turn: a queued prompt could not be taken back.
    assert.equal(w.service.store.listDeliveries({ states: ['pending'] }).length, 1);

    w.release();
    await until('coordinator is woken', () => wakes(w, 'hold') === 1);
    await sleep(200);
    assert.equal(wakes(w, 'hold'), 1);
  });
});

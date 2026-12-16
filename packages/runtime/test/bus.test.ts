/**
 * The ring-buffer bus: wraparound parity against a brute-force oracle,
 * per-session buckets, lagged-subscriber accounting, seed continuation, and
 * the gapless `history({ since })` + `subscribe({ since })` join.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamItem } from '@dirijen/protocol';
import { createBus } from '../src/bus.ts';

const agent = (bus: ReturnType<typeof createBus>, sessionId: string, text: string): StreamItem =>
  bus.publishAgent({
    sessionId,
    adapterId: 'synthetic',
    parentSessionId: null,
    event: { type: 'text.delta', text },
  });

const runtimeGlobal = (bus: ReturnType<typeof createBus>): StreamItem =>
  bus.publishRuntime({ type: 'adapter.registered', adapterId: 'synthetic', source: 'user' }, null);

const runtimeFor = (bus: ReturnType<typeof createBus>, sessionId: string): StreamItem =>
  bus.publishRuntime({ type: 'session.state', sessionId, state: 'idle' }, sessionId);

/** Pull one item, failing the test instead of hanging if the bus stalls. */
async function nextItem(iterator: AsyncIterator<StreamItem>, label = 'subscriber item'): Promise<StreamItem> {
  const timeout = new Promise<never>((_resolve, reject) => {
    setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 2_000);
  });
  const result = await Promise.race([iterator.next(), timeout]);
  assert.equal(result.done, false, `${label}: iterator ended early`);
  return result.value;
}

test('wraparound parity: ring, buckets and history match a brute-force filter', () => {
  const LIMIT = 10;
  const bus = createBus({ historyLimit: LIMIT });
  const published: StreamItem[] = [];
  const sessions = ['ses_a', 'ses_b', 'ses_c'];

  for (let i = 0; i < 120; i += 1) {
    if (i % 17 === 16) published.push(runtimeGlobal(bus));
    else if (i % 11 === 10) published.push(runtimeFor(bus, sessions[i % 3] as string));
    else published.push(agent(bus, sessions[i % 3] as string, `t${i}`));

    // Oracle: the retained window is the newest LIMIT published items.
    const retained = published.slice(-LIMIT);
    const retainedSeqs = new Set(retained.map((item) => item.seq));
    assert.deepEqual(bus.items(), retained, `items() at publish ${i}`);
    for (const sessionId of sessions) {
      const expected = published.filter((item) => item.sessionId === sessionId && retainedSeqs.has(item.seq));
      assert.deepEqual(bus.itemsFor(sessionId), expected, `itemsFor(${sessionId}) at publish ${i}`);
      assert.deepEqual(bus.history({ sessionId }), expected, `history(${sessionId}) at publish ${i}`);
    }
  }
  bus.close();
});

test('history({ since }) binary-searches the bucket/global ring without duplicates', () => {
  const bus = createBus({ historyLimit: 50 });
  const published: StreamItem[] = [];
  for (let i = 0; i < 40; i += 1) {
    published.push(
      i % 5 === 4 ? runtimeFor(bus, 'ses_a') : agent(bus, i % 2 === 0 ? 'ses_a' : 'ses_b', `t${i}`),
    );
  }
  const retained = new Set(bus.items().map((item) => item.seq));
  for (const since of [0, 1, 7, 20, 39, 40, 1_000]) {
    assert.deepEqual(
      bus.history({ since }).map((i) => i.seq),
      published.filter((i) => retained.has(i.seq) && i.seq > since).map((i) => i.seq),
      `history since=${since}`,
    );
    assert.deepEqual(
      bus.history({ sessionId: 'ses_a', since }).map((i) => i.seq),
      published
        .filter((i) => retained.has(i.seq) && i.sessionId === 'ses_a' && i.seq > since)
        .map((i) => i.seq),
      `history ses_a since=${since}`,
    );
    assert.deepEqual(
      bus.agentHistory({ sessionId: 'ses_a', since }).map((i) => i.seq),
      published
        .filter(
          (i) => retained.has(i.seq) && i.sessionId === 'ses_a' && i.seq > since && i.stream === 'agent',
        )
        .map((i) => i.seq),
      `agentHistory ses_a since=${since}`,
    );
  }
  // items() is a snapshot: mutating it cannot reach into the ring.
  const snapshot = bus.items() as StreamItem[];
  snapshot.pop();
  assert.equal(bus.items().length, 40);
  bus.close();
});

test('eviction drops emptied session buckets; lastSeqFor tracks the bucket tail', () => {
  const bus = createBus({ historyLimit: 5 });
  agent(bus, 'ses_a', 'old');
  agent(bus, 'ses_a', 'old');
  assert.equal(bus.lastSeqFor('ses_a'), 2);
  assert.equal(bus.lastSeqFor('ses_missing'), 0);
  runtimeGlobal(bus);
  assert.equal(bus.lastSeqFor(null), 3, 'runtime-global items live in the null bucket');

  for (let i = 0; i < 5; i += 1) agent(bus, 'ses_b', `b${i}`);
  // ses_a and the runtime-global item have all wrapped out of the window.
  assert.deepEqual(bus.itemsFor('ses_a'), []);
  assert.equal(bus.lastSeqFor('ses_a'), 0);
  assert.equal(bus.lastSeqFor(null), 0);
  assert.equal(bus.itemsFor('ses_b').length, 5);
  assert.equal(bus.lastSeqFor('ses_b'), bus.lastSeq());

  // A bucket recreated after eviction starts clean.
  const again = agent(bus, 'ses_a', 'new');
  assert.deepEqual(
    bus.itemsFor('ses_a').map((i) => i.seq),
    [again.seq],
  );
  bus.close();
});

test('a lagging subscriber gets one stream.lagged notice, then the survivors', async () => {
  const bus = createBus({ historyLimit: 100, subscriberLimit: 3 });
  const iterator = bus.subscribe()[Symbol.asyncIterator]();
  // Start the generator so the subscriber registers, then flood its queue
  // without pulling: 8 publishes into a limit-3 queue drops the oldest 5.
  const firstPull = iterator.next();
  await new Promise((resolve) => setImmediate(resolve));
  const published: StreamItem[] = [];
  for (let i = 0; i < 8; i += 1) published.push(agent(bus, 'ses_a', `t${i}`));

  const notice = await firstPull;
  assert.equal(notice.done, false);
  assert.equal(notice.value.stream, 'runtime');
  assert.equal(notice.value.sessionId, null);
  assert.deepEqual(notice.value.event, {
    type: 'stream.lagged',
    fromSeq: published[0]?.seq,
    toSeq: (published[0]?.seq ?? 0) + 5,
    missed: 5,
  });

  const survivors: number[] = [];
  for (let i = 0; i < 3; i += 1) survivors.push((await nextItem(iterator)).seq);
  assert.deepEqual(
    survivors,
    published.slice(-3).map((i) => i.seq),
  );
  await iterator.return?.();
  bus.close();
});

test('seed() restores without notifying and continues the sequence', async () => {
  const bus = createBus({ historyLimit: 3 });
  const seedItem = (seq: number, sessionId: string): StreamItem => ({
    stream: 'agent',
    seq,
    at: seq,
    sessionId,
    adapterId: 'synthetic',
    parentSessionId: null,
    event: { type: 'text.delta', text: `seed-${seq}` },
  });
  const seeded: StreamItem[] = [
    seedItem(10, 'ses_a'),
    seedItem(11, 'ses_b'),
    seedItem(12, 'ses_a'),
    seedItem(13, 'ses_b'),
    seedItem(14, 'ses_a'),
  ];

  const iterator = bus.subscribe()[Symbol.asyncIterator]();
  const firstPull = iterator.next();
  await new Promise((resolve) => setImmediate(resolve));
  bus.seed(seeded);

  // Only the newest `historyLimit` seeded items are retained, in order.
  assert.deepEqual(
    bus.items().map((i) => i.seq),
    [12, 13, 14],
  );
  assert.deepEqual(
    bus.itemsFor('ses_a').map((i) => i.seq),
    [12, 14],
  );
  assert.equal(bus.lastSeq(), 14);
  assert.equal(bus.lastSeqFor('ses_a'), 14);
  assert.equal(bus.lastSeqFor('ses_b'), 13);

  const live = agent(bus, 'ses_a', 'live');
  assert.equal(live.seq, 15, 'the sequence continues past the seed');
  // The subscriber saw only the live item — seed() never notifies.
  const received = await firstPull;
  assert.equal(received.done, false);
  assert.equal(received.value.seq, 15);
  await iterator.return?.();
  bus.close();
});

test('history({ since }) then subscribe({ since }) joins with no gap or duplicate', async () => {
  const bus = createBus({ historyLimit: 100 });
  for (let i = 0; i < 10; i += 1) agent(bus, 'ses_a', `t${i}`);
  const middle = bus.history({ sessionId: 'ses_a' })[4];
  assert.ok(middle);

  const backfill = bus.history({ sessionId: 'ses_a', since: middle.seq }).map((i) => i.seq);

  const iterator = bus.subscribe({ sessionId: 'ses_a', since: middle.seq })[Symbol.asyncIterator]();
  const firstPull = iterator.next();
  await new Promise((resolve) => setImmediate(resolve));
  const liveSeqs: number[] = [];
  for (let i = 0; i < 3; i += 1) liveSeqs.push(agent(bus, 'ses_a', `live-${i}`).seq);
  // A different session's item must not enter this subscription.
  agent(bus, 'ses_b', 'other');

  const first = await firstPull;
  assert.equal(first.done, false);
  const second = await nextItem(iterator);
  const third = await nextItem(iterator);
  const joined = [first.value.seq, second.seq, third.seq];
  assert.deepEqual(joined, liveSeqs);

  const combined = [...backfill, ...joined];
  assert.deepEqual(
    combined,
    Array.from({ length: combined.length }, (_, i) => middle.seq + 1 + i),
  );
  assert.equal(new Set(combined).size, combined.length, 'no duplicates at the join');
  await iterator.return?.();
  bus.close();
});

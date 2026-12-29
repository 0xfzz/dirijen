/**
 * Retained-memory observability without changing public event payloads.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBus } from '../src/bus.ts';

test('oldestRetained exposes evicted-prefix boundaries without changing history or subscriptions', async () => {
  const bus = createBus({ historyLimit: 2, now: () => 0 });
  if (bus.oldestRetained === undefined) throw new Error('retained-boundary capability is unavailable');
  const oldestRetained = bus.oldestRetained.bind(bus);
  const published = [1, 2, 3].map((index) =>
    bus.publishAgent({
      sessionId: 'session',
      adapterId: 'synthetic',
      parentSessionId: null,
      event: { type: 'text.delta', text: `event-${index}` },
    }),
  );
  assert.equal(oldestRetained()?.seq, 2);
  assert.equal(oldestRetained('session')?.seq, 2);
  assert.equal(oldestRetained('unknown'), undefined);
  assert.deepEqual(
    bus.history({ sessionId: 'session' }).map((item) => item.seq),
    [2, 3],
    'existing history stays a retained-tails API, never a fabricated complete log',
  );

  const iterator = bus.subscribe()[Symbol.asyncIterator]();
  const waiting = iterator.next();
  await new Promise((resolve) => setImmediate(resolve));
  const live = bus.publishAgent({
    sessionId: 'session',
    adapterId: 'synthetic',
    parentSessionId: null,
    event: { type: 'text.delta', text: 'live' },
  });
  const delivered = await waiting;
  assert.equal(delivered.done, false);
  assert.equal(delivered.value.seq, published.at(-1)!.seq + 1);
  assert.equal(live.seq, 4);
  await iterator.return?.();
  bus.close();
});

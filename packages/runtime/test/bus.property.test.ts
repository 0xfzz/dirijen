/**
 * Bus retention invariants, quantified against a brute-force oracle: after
 * publishing an arbitrary mixed agent/runtime stream into a bus with a small
 * history limit, the cross-session ring is exactly the last `historyLimit`
 * items, and each session keeps its own last `historyLimit` items regardless of
 * how much other sessions publish.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamItem } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { createBus } from '../src/bus.ts';
import { fcParams } from './setup-fc.ts';

const publishedArb = fc.array(
  fc.record({ sessionId: fc.string(), text: fc.string(), runtime: fc.boolean() }),
  { maxLength: 24 },
);

test('property: retained history equals the brute-force slice/filter oracle', async () => {
  await fc.assert(
    fc.property(
      publishedArb,
      fc.integer({ min: 1, max: 8 }),
      fc.option(fc.string()),
      fc.nat({ max: 26 }),
      (published, historyLimit, querySessionId, since) => {
        const bus = createBus({ historyLimit, now: () => 0 });
        const all: StreamItem[] = published.map((entry) =>
          entry.runtime
            ? bus.publishRuntime(
                { type: 'prompt.submitted', sessionId: entry.sessionId, turnId: 'turn-1', text: entry.text },
                entry.sessionId,
              )
            : bus.publishAgent({
                sessionId: entry.sessionId,
                adapterId: 'synthetic',
                parentSessionId: null,
                event: { type: 'text.delta', text: entry.text },
              }),
        );

        const retained = all.slice(-historyLimit);
        assert.equal(bus.lastSeq(), all.length, 'lastSeq is every published seq, evicted or not');
        assert.deepEqual(bus.items(), retained, 'global ring keeps the last historyLimit items in order');

        const retainedFor = (sessionId: string): StreamItem[] =>
          all.filter((item) => item.sessionId === sessionId).slice(-historyLimit);
        const sessionFilter = querySessionId ? querySessionId : undefined;
        const expectedHistory = (sessionFilter === undefined ? retained : retainedFor(sessionFilter)).filter(
          (item) => item.seq > since,
        );
        assert.deepEqual(
          bus.history({
            ...(sessionFilter !== undefined ? { sessionId: sessionFilter } : {}),
            since,
          }),
          expectedHistory,
          'history matches the oracle for its scope',
        );

        for (const probe of [querySessionId ?? '', 'never-published-session']) {
          const expectedFor = retainedFor(probe);
          assert.deepEqual(bus.itemsFor(probe), expectedFor, `itemsFor(${JSON.stringify(probe)})`);
          assert.equal(
            bus.lastSeqFor(probe),
            expectedFor.length > 0 ? (expectedFor[expectedFor.length - 1]?.seq ?? 0) : 0,
            `lastSeqFor(${JSON.stringify(probe)})`,
          );
        }
        bus.close();
      },
    ),
    fcParams,
  );
});

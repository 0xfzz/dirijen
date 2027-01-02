import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionRequest } from '@dirijen/web-sdk';
import * as fc from 'fast-check';
import {
  askKey,
  attentionNotice,
  INITIAL_ANNOUNCE_STATE,
  observeAsks,
  takeDue,
} from '../src/client/attention/inbox/announce-model.ts';
import { nextBlocked, selectWaiting } from '../src/client/attention/inbox/inbox-model.ts';

const askArb = fc.record(
  {
    id: fc.integer({ min: 0, max: 30 }).map((n) => `att_${n}`),
    sessionId: fc.integer({ min: 0, max: 5 }).map((n) => `s${n}`),
    createdAt: fc.integer({ min: 0, max: 20 }),
    expiresAt: fc.integer({ min: 0, max: 40 }),
  },
  { requiredKeys: ['id', 'sessionId', 'createdAt'] },
);
const asksArb = fc.uniqueArray(askArb, { selector: askKey, maxLength: 12 });

test('waiting order keeps every live ask, oldest first, whatever the input order', async () => {
  await fc.assert(
    fc.property(asksArb, fc.integer({ min: 0, max: 40 }), (asks, now) => {
      const waiting = selectWaiting(asks, now);
      assert.equal(waiting.length, asks.filter((a) => a.expiresAt === undefined || a.expiresAt > now).length);
      for (let i = 1; i < waiting.length; i += 1) {
        assert.ok((waiting[i - 1]?.createdAt ?? 0) <= (waiting[i]?.createdAt ?? 0));
      }
      assert.deepEqual(selectWaiting([...asks].reverse(), now), waiting);
    }),
  );
});

test('repeated jumps visit every blocked agent exactly once per cycle', async () => {
  await fc.assert(
    fc.property(asksArb, (asks) => {
      const agents = new Set(asks.map((a) => a.sessionId));
      const visited: string[] = [];
      let current: string | null = null;
      for (let i = 0; i < agents.size; i += 1) {
        const target: { sessionId: string } | undefined = nextBlocked(asks, current);
        assert.ok(target !== undefined);
        current = target.sessionId;
        visited.push(current);
      }
      assert.equal(new Set(visited).size, agents.size);
      assert.equal(nextBlocked(asks, current)?.sessionId, visited[0]);
    }),
  );
});

test('no ask is announced twice, none from the first list, and only waiting ones', async () => {
  await fc.assert(
    fc.property(fc.array(fc.tuple(asksArb, fc.boolean()), { maxLength: 8 }), (steps) => {
      let state = INITIAL_ANNOUNCE_STATE;
      const announced = new Set<string>();
      const first = new Set((steps[0]?.[0] ?? []).map(askKey));
      for (const [asks, flush] of steps) {
        state = observeAsks(state, asks);
        if (!flush) continue;
        const taken = takeDue(state, asks);
        state = taken.state;
        for (const due of taken.due) {
          const key = askKey(due);
          assert.ok(!announced.has(key) && !first.has(key) && asks.includes(due));
          announced.add(key);
        }
      }
    }),
  );
});

test('notification text depends only on the kind and the count', async () => {
  const content = fc.record({
    title: fc.string(),
    detail: fc.string(),
    command: fc.string(),
    path: fc.string(),
  });
  const kinds = fc.oneof(fc.constantFrom('permission', 'question', 'plan', 'limit'), fc.string());
  await fc.assert(
    fc.property(fc.array(fc.tuple(kinds, content, content), { minLength: 1, maxLength: 4 }), (entries) => {
      const build = (side: 1 | 2): AttentionRequest[] =>
        entries.map((entry, index) => ({
          id: `att_${index}`,
          sessionId: 's1',
          generation: 1,
          createdAt: index,
          canDefer: false,
          kind: entry[0] as AttentionRequest['kind'],
          title: entry[side].title,
          detail: entry[side].detail,
          meta: { command: entry[side].command, path: entry[side].path },
        }));
      assert.deepEqual(attentionNotice(build(1)), attentionNotice(build(2)));
    }),
  );
});

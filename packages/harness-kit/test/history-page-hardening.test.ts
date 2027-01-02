import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { pageNewestFirst } from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

const messageAt = (seq: number, at = seq): Message => ({
  id: `native_${seq}`,
  sessionId: 's',
  seq,
  at,
  role: 'user',
  blocks: [{ type: 'text', text: String(seq) }],
});

test('legacy paging remains exact while incremental limits default and clamp', () => {
  const messages = [messageAt(0), messageAt(1), messageAt(2)];
  assert.deepEqual(pageNewestFirst(messages, undefined, 2), {
    messages: [messages[1], messages[2]],
    nextCursor: '1',
  });
  assert.throws(() => pageNewestFirst(messages, '4', 2), /invalid history cursor/);

  for (const [raw, expected] of [
    [undefined, 40],
    [0, 1],
    [-5, 1],
    [2.9, 2],
    [201, 200],
    [Number.POSITIVE_INFINITY, 200],
    [Number.NaN, 40],
  ] as const) {
    const window = pageNewestFirst(undefined, raw);
    assert.equal(window.limit, expected);
    assert.equal(window.end, undefined);
  }

  const many = Array.from({ length: 205 }, (_, index) => messageAt(index));
  const window = pageNewestFirst(undefined, 1000);
  for (const message of many) window.add(message);
  assert.equal(window.page().messages.length, 200);
  assert.deepEqual(window.page().messages, many.slice(5));
  assert.equal(window.page().nextCursor, '5');
});

test('incremental admission releases evicted/newer payloads and preserves sparse native order', () => {
  const window = pageNewestFirst('8', 2);
  assert.equal(window.end, 8);
  assert.deepEqual(window.add(messageAt(0, 100)), { accepted: true, released: [] });
  assert.deepEqual(window.add(messageAt(3, 100)), { accepted: true, released: [] });
  assert.deepEqual(window.add(messageAt(7, 100)), { accepted: true, released: [messageAt(0, 100)] });
  const newer = messageAt(8, 100);
  assert.deepEqual(window.add(newer), { accepted: false, released: [newer] });
  assert.deepEqual(window.page(), {
    messages: [messageAt(3, 100), messageAt(7, 100)],
    nextCursor: '3',
  });

  const all = [
    messageAt(0, 100),
    messageAt(3, 100),
    messageAt(7, 100),
    messageAt(20, 100),
    messageAt(25, 100),
  ];
  const collected: Message[] = [];
  let cursor: string | undefined;
  for (let count = 0; count <= all.length; count += 1) {
    const page = pageNewestFirst(cursor, 2);
    for (const message of all) page.add(message);
    const result = page.page();
    collected.unshift(...result.messages);
    cursor = result.nextCursor;
    if (cursor === undefined) break;
  }
  assert.deepEqual(collected, all);
  assert.ok(collected.every((message) => message.at === 100));
});

test('incremental cursors reject foreign values and zero/empty are the oldest page', () => {
  for (const cursor of ['abc', '-1', '1.5', 'Infinity']) {
    assert.throws(() => pageNewestFirst(cursor, 2), /invalid history cursor/);
  }
  for (const cursor of ['0', '']) {
    const oldest = pageNewestFirst(cursor, 2);
    const rejected = oldest.add(messageAt(0));
    assert.equal(rejected.accepted, false);
    assert.deepEqual(
      rejected.released.map((message) => message.seq),
      [0],
    );
    assert.deepEqual(oldest.page(), { messages: [] });
  }
});

test('property: incremental backward windows cover sparse native sequences exactly once', async () => {
  await fc.assert(
    fc.property(
      fc.uniqueArray(fc.integer({ min: 0, max: 200 }), { maxLength: 35 }),
      fc.option(fc.integer({ min: -5, max: 250 }), { nil: undefined }),
      (rawIndexes, rawLimit) => {
        const indexes = [...rawIndexes].sort((a, b) => a - b);
        const all = indexes.map((seq) => messageAt(seq, 100));
        const collected: Message[] = [];
        let cursor: string | undefined;
        for (let count = 0; count <= all.length; count += 1) {
          const window = pageNewestFirst(cursor, rawLimit);
          for (const message of all) window.add(message);
          const page = window.page();
          collected.unshift(...page.messages);
          cursor = page.nextCursor;
          if (cursor === undefined) break;
          if (count === all.length) assert.fail('native history cursor did not terminate');
        }
        assert.deepEqual(collected, all);
      },
    ),
    fcParams,
  );
});

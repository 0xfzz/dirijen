/**
 * Live transcript fold invariants (`fold.ts`): real-time delta adoption,
 * interleaved subagent isolation, immutable touched-message cloning, and
 * immediate `session.rolledBack` projection trimming.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type StreamItem as CoreStreamItem, project } from '@dirijen/core';
import type { Message, StreamItem } from '@dirijen/web-sdk';
import { createFolder } from '../src/client/thread/fold.ts';

test('live folder adopts main assistant across interleaved subagent messages', () => {
  const seed: Message[] = [
    {
      id: 'msg_10',
      sessionId: 'ses_1',
      seq: 10,
      at: 1000,
      role: 'user',
      turnId: 'turn_1',
      blocks: [{ type: 'text', text: 'go' }],
    },
    {
      id: 'msg_11',
      sessionId: 'ses_1',
      seq: 11,
      at: 1001,
      role: 'assistant',
      turnId: 'turn_1',
      blocks: [{ type: 'text', text: 'Checking' }],
    },
    {
      id: 'msg_12',
      sessionId: 'ses_1',
      seq: 12,
      at: 1002,
      role: 'assistant',
      turnId: 'turn_1',
      agentId: 'sub_1',
      blocks: [{ type: 'text', text: 'Subagent output' }],
    },
  ];

  const folder = createFolder(seed);
  const before = folder.messages();

  const item: StreamItem = {
    stream: 'agent',
    seq: 13,
    at: 1003,
    sessionId: 'ses_1',
    adapterId: 'demo',
    parentSessionId: null,
    turnId: 'turn_1',
    event: { type: 'text.delta', text: ' more' },
  };
  folder.apply(item);

  const after = folder.messages();
  assert.equal(after.length, 3, 'did not split main assistant after subagent');
  assert.equal(after[0], before[0], 'untouched message kept referential identity');
  assert.notEqual(after[1], before[1], 'mutated message received a fresh reference');
  assert.deepEqual(after[1]?.blocks, [{ type: 'text', text: 'Checking more' }]);
});

test('live folder handles session.rolledBack immediately without reload', () => {
  const folder = createFolder([]);
  const apply = (item: StreamItem) => folder.apply(item);

  apply({
    stream: 'runtime',
    seq: 1,
    at: 100,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'first' },
  });
  apply({
    stream: 'agent',
    seq: 2,
    at: 101,
    sessionId: 'ses_1',
    adapterId: 'demo',
    parentSessionId: null,
    turnId: 'turn_1',
    event: { type: 'text.delta', text: 'answer 1' },
  });
  apply({
    stream: 'runtime',
    seq: 3,
    at: 102,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_2', text: 'second' },
  });
  apply({
    stream: 'agent',
    seq: 4,
    at: 103,
    sessionId: 'ses_1',
    adapterId: 'demo',
    parentSessionId: null,
    turnId: 'turn_2',
    event: { type: 'text.delta', text: 'answer 2' },
  });

  assert.equal(folder.messages().length, 4);

  apply({
    stream: 'runtime',
    seq: 5,
    at: 104,
    sessionId: 'ses_1',
    event: { type: 'session.rolledBack', sessionId: 'ses_1', turnId: 'turn_2' },
  });

  const remaining = folder.messages();
  assert.equal(remaining.length, 2);
  assert.equal(remaining[0]?.turnId, 'turn_1');
  assert.equal(remaining[1]?.turnId, 'turn_1');
});

test('live folder matches core projection for a settled turn', () => {
  const items: CoreStreamItem[] = [
    {
      stream: 'runtime',
      seq: 1,
      at: 100,
      sessionId: 'ses_1',
      event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'hello' },
    },
    {
      stream: 'agent',
      seq: 2,
      at: 101,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'text.delta', text: 'hi' },
    },
    {
      stream: 'agent',
      seq: 3,
      at: 102,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'text.delta', text: ' there' },
    },
    {
      stream: 'agent',
      seq: 4,
      at: 103,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'turn.completed', stopReason: 'end_turn' },
    },
  ];

  const folder = createFolder([]);
  for (const item of items) folder.apply(item);

  assert.deepEqual(folder.messages(), project(items));
});

test('createFolder clears messages on session.deleted and session.created', () => {
  const folder = createFolder([]);
  folder.apply({
    stream: 'runtime',
    seq: 1,
    at: 100,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'old' },
  });
  assert.equal(folder.messages().length, 1);

  folder.apply({
    stream: 'runtime',
    seq: 2,
    at: 101,
    sessionId: 'ses_1',
    event: { type: 'session.deleted', sessionId: 'ses_1' },
  });
  assert.equal(folder.messages().length, 0);

  folder.apply({
    stream: 'runtime',
    seq: 3,
    at: 102,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_2', text: 'new' },
  });
  folder.apply({
    stream: 'runtime',
    seq: 4,
    at: 103,
    sessionId: 'ses_1',
    event: {
      type: 'session.created',
      sessionId: 'ses_1',
      adapterId: 'pi',
      parentSessionId: null,
      cwd: '/tmp',
    },
  });
  assert.equal(folder.messages().length, 0);
});

test('a live compaction is ONE block that turns into its outcome', () => {
  // Without the fold the live thread stacked two dividers ("Compacting context",
  // then "Context compacted") where core's projector shows one.
  const folder = createFolder([]);
  const item = (seq: number, event: Record<string, unknown>) =>
    ({
      stream: 'agent',
      seq,
      at: 100 + seq,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      event,
    }) as unknown as StreamItem;

  folder.apply(item(1, { type: 'compaction', status: 'started' }));
  const whileRunning = folder.messages().flatMap((m) => m.blocks);
  assert.deepEqual(whileRunning, [{ type: 'compaction', status: 'started' }]);

  folder.apply(
    item(2, { type: 'compaction', status: 'completed', tokensBefore: 64_000, tokensAfter: 18_500 }),
  );
  assert.deepEqual(
    folder.messages().flatMap((m) => m.blocks),
    [{ type: 'compaction', status: 'completed', tokensBefore: 64_000, tokensAfter: 18_500 }],
  );

  // A second compaction is its own block, not a rewrite of the first.
  folder.apply(item(3, { type: 'compaction', status: 'started' }));
  folder.apply(item(4, { type: 'compaction', status: 'failed' }));
  assert.deepEqual(
    folder
      .messages()
      .flatMap((m) => m.blocks)
      .map((b) => b.type === 'compaction' && b.status),
    ['completed', 'failed'],
  );
});

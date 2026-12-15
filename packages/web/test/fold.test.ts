/**
 * Live transcript fold invariants (`fold.ts`): real-time delta adoption,
 * interleaved subagent isolation, immutable touched-message cloning, and
 * immediate `session.rolledBack` projection trimming.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type StreamItem as CoreStreamItem, project } from '@dirijen/core';
import type { Message, StreamItem } from '@dirijen/web-sdk';
import { createFolder, mergeOlderMessages } from '../src/client/thread/fold.ts';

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

test('a prompt.submitted already in the seed is not pushed a second time', () => {
  // Onboarding: the prompt lands in the core log before the pane mounts, so
  // the snapshot seed already carries the user bubble (seq = the prompt's
  // seq). Replaying the same submission into the fold must not duplicate it.
  const seed: Message[] = [
    {
      id: 'msg_10',
      sessionId: 'ses_1',
      seq: 10,
      at: 1000,
      role: 'user',
      turnId: 'turn_1',
      blocks: [{ type: 'text', text: 'first prompt' }],
    },
  ];
  const folder = createFolder(seed);
  folder.apply({
    stream: 'runtime',
    seq: 10,
    at: 1000,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'first prompt' },
  });
  assert.equal(folder.messages().length, 1);
  assert.ok(JSON.stringify(folder.messages()[0]?.blocks).includes('first prompt'));

  // A genuinely new prompt (new seq) still lands.
  folder.apply({
    stream: 'runtime',
    seq: 20,
    at: 2000,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_2', text: 'second prompt' },
  });
  assert.equal(folder.messages().length, 2);
});

test('mergeOlderMessages drops the native copy of the boundary prompt', () => {
  const user = (id: string, seq: number, text: string): Message => ({
    id,
    sessionId: 'ses_1',
    seq,
    at: seq,
    role: 'user',
    blocks: [{ type: 'text', text }],
  });
  const assistant = (id: string, seq: number, text: string): Message => ({
    id,
    sessionId: 'ses_1',
    seq,
    at: seq,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
  });

  // Just-created session: native history holds only the first prompt, which
  // the core fold also carries — the prompt must appear exactly once.
  const justCreated = mergeOlderMessages(
    [user('native_0', 0, 'hello there')],
    [user('msg_4', 4, 'hello there'), assistant('msg_7', 7, 'hi')],
  );
  assert.deepEqual(
    justCreated.map((m) => m.id),
    ['msg_4', 'msg_7'],
  );

  // Pruned core log: genuinely older native turns survive, the overlapping
  // turn does not repeat.
  const pruned = mergeOlderMessages(
    [
      user('native_0', 0, 'old question'),
      assistant('native_1', 1, 'old answer'),
      user('native_2', 2, 'new prompt'),
    ],
    [user('msg_40', 40, 'new prompt'), assistant('msg_41', 41, 'new answer')],
  );
  assert.deepEqual(
    pruned.map((m) => m.id),
    ['native_0', 'native_1', 'msg_40', 'msg_41'],
  );

  // No overlap: plain concatenation.
  const disjoint = mergeOlderMessages([user('native_0', 0, 'past')], [user('msg_4', 4, 'present')]);
  assert.deepEqual(
    disjoint.map((m) => m.id),
    ['native_0', 'msg_4'],
  );
});

test('mergeOlderMessages anchors on the LAST copy of a repeated prompt, and tolerates whitespace/suffix drift', () => {
  const user = (id: string, seq: number, text: string): Message => ({
    id,
    sessionId: 'ses_1',
    seq,
    at: seq,
    role: 'user',
    blocks: [{ type: 'text', text }],
  });
  const assistant = (id: string, seq: number, text: string): Message => ({
    id,
    sessionId: 'ses_1',
    seq,
    at: seq,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
  });

  // The same prompt text twice in native history: anchoring on the FIRST
  // match used to drop every older turn between the two copies.
  const repeated = mergeOlderMessages(
    [
      user('n1', 1, 'continue'),
      assistant('n2', 2, 'old answer'),
      user('n3', 3, 'continue'),
      assistant('n4', 4, 'boundary answer'),
    ],
    [user('c1', 5, 'continue'), assistant('c2', 6, 'boundary answer')],
  );
  assert.deepEqual(
    repeated.map((m) => m.id),
    ['n1', 'n2', 'c1', 'c2'],
    'only the boundary copy (the last one) is dropped as overlap',
  );

  // Native boundary text with a trailing newline the core log stripped:
  // still the same prompt, never duplicated.
  const whitespace = mergeOlderMessages(
    [user('n1', 1, 'old q'), assistant('n2', 2, 'old a'), user('n3', 3, 'new prompt\n')],
    [user('c1', 4, 'new prompt'), assistant('c2', 5, 'new a')],
  );
  assert.deepEqual(
    whitespace.map((m) => m.id),
    ['n1', 'n2', 'c1', 'c2'],
  );

  // Native boundary text carrying an attachment suffix the core log dropped.
  const suffixed = mergeOlderMessages(
    [user('n1', 1, 'old q'), assistant('n2', 2, 'old a'), user('n3', 3, 'look at this\n[image: shot.png]')],
    [user('c1', 4, 'look at this'), assistant('c2', 5, 'i see it')],
  );
  assert.deepEqual(
    suffixed.map((m) => m.id),
    ['n1', 'n2', 'c1', 'c2'],
  );
});

test('createFolder closes every still-running task block sharing a taskId without touching finished turns', () => {
  const folder = createFolder([
    {
      id: 'm0',
      sessionId: 'ses_1',
      seq: 1,
      at: 1,
      role: 'assistant',
      blocks: [{ type: 'task', taskId: 'bg1', kind: 'shell', status: 'ok' }],
    },
    {
      id: 'm1',
      sessionId: 'ses_1',
      seq: 2,
      at: 2,
      role: 'assistant',
      blocks: [{ type: 'task', taskId: 'bg1', kind: 'shell', status: 'running' }],
    },
    {
      id: 'm2',
      sessionId: 'ses_1',
      seq: 3,
      at: 3,
      role: 'assistant',
      blocks: [{ type: 'task', taskId: 'bg1', kind: 'shell', status: 'running' }],
    },
  ]);

  folder.apply({
    stream: 'agent',
    seq: 4,
    at: 4,
    sessionId: 'ses_1',
    adapterId: 'agy',
    parentSessionId: null,
    event: { type: 'task.finished', taskId: 'bg1', status: 'cancelled' },
  });

  const statuses = folder.messages().map((m) => {
    const b = m.blocks[0];
    return b?.type === 'task' ? b.status : undefined;
  });
  assert.deepEqual(statuses, ['ok', 'cancelled', 'cancelled']);
});

test('mergeOlderMessages does not drop older history when a short core prompt is a prefix of an older prompt', () => {
  const user = (id: string, seq: number, text: string) => ({
    id,
    sessionId: 'ses_1',
    seq,
    at: seq,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }],
  });
  const assistant = (id: string, seq: number, text: string) => ({
    id,
    sessionId: 'ses_1',
    seq,
    at: seq,
    role: 'assistant' as const,
    blocks: [{ type: 'text' as const, text }],
  });

  // Disjoint history where `core[0]` is a short prompt ("ok" / "test") that
  // happens to prefix an earlier native prompt: must prepend all older messages.
  const mergedShort = mergeOlderMessages(
    [
      user('n1', 1, 'test the auth flow'),
      assistant('n2', 2, 'auth tests pass'),
      user('n3', 3, 'ok let us ship'),
      assistant('n4', 4, 'shipped'),
    ],
    [user('c1', 5, 'test'), assistant('c2', 6, 'completely different reply')],
  );
  assert.deepEqual(
    mergedShort.map((m) => m.id),
    ['n1', 'n2', 'n3', 'n4', 'c1', 'c2'],
  );

  // Also without an assistant reply on the core side, short prompts (<24 chars)
  // must not match unrelated longer prompts via startsWith.
  const mergedNoReply = mergeOlderMessages(
    [user('n1', 1, 'ok sounds good'), assistant('n2', 2, 'great')],
    [user('c1', 3, 'ok')],
  );
  assert.deepEqual(
    mergedNoReply.map((m) => m.id),
    ['n1', 'n2', 'c1'],
  );
});

test('createFolder preserves earlier block references when streaming deltas into a trailing text block', () => {
  const folder = createFolder([
    {
      id: 'm1',
      sessionId: 'ses_1',
      seq: 1,
      at: 1,
      role: 'assistant',
      turnId: 't1',
      blocks: [
        { type: 'tool_call', id: 'tc1', name: 'read_file', status: 'ok' },
        { type: 'text', text: 'hello' },
      ],
    },
  ]);

  const initialMessages = folder.messages();
  const initialToolBlock = initialMessages[0]?.blocks[0];

  folder.apply({
    stream: 'agent',
    seq: 2,
    at: 2,
    sessionId: 'ses_1',
    adapterId: 'agy',
    parentSessionId: null,
    turnId: 't1',
    event: { type: 'text.delta', text: ' world' },
  });

  const nextMessages = folder.messages();
  assert.equal(nextMessages[0]?.blocks[0], initialToolBlock, 'untouched earlier block keeps identity');
  assert.deepEqual(nextMessages[0]?.blocks[1], { type: 'text', text: 'hello world' });
});

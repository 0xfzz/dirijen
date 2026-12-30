/**
 * Live transcript fold invariants (`fold.ts`): real-time delta adoption,
 * interleaved subagent isolation, immutable touched-message cloning, and
 * immediate `session.rolledBack` projection trimming.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamItem as CoreStreamItem } from '@dirijen/protocol';
import { project } from '@dirijen/runtime';
import type { Message, StreamItem } from '@dirijen/web-sdk';
import { contextDisplay, liveContext } from '../src/client/lib/context-usage.ts';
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

test('mergeOlderMessages drops a newer native suffix already covered by core', () => {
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
  const older = [
    user('n1', 1, 'can you inspect the authentication middleware'),
    assistant('n2', 2, 'auth middleware answer'),
    user('n3', 3, 'now summarize all failing integration tests'),
    assistant('n4', 4, 'integration summary answer'),
  ];
  const core = [
    user('c1', 5, 'earlier conversation prompt before the retained window'),
    assistant('c2', 6, 'earlier answer'),
    user('c3', 7, 'can you inspect the authentication middleware'),
    assistant('c4', 8, 'auth middleware answer'),
    user('c5', 9, 'now summarize all failing integration tests'),
    assistant('c6', 10, 'integration summary answer'),
  ];
  const merged = mergeOlderMessages(older, core);
  assert.deepEqual(
    merged.map((m) => m.id),
    core.map((m) => m.id),
    'a native page that is a suffix of core adds no duplicate turns',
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

test('applyBatch folds a whole frame like sequential apply and matches core projection', () => {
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

  const batched = createFolder([]);
  batched.applyBatch(items);
  assert.deepEqual(batched.messages(), project(items), 'one batch folds exactly like core');

  const sequential = createFolder([]);
  for (const item of items) sequential.apply(item);
  assert.deepEqual(batched.messages(), sequential.messages(), 'batch and sequential agree');
});

test('applyBatch clones each touched message shell once and never mutates the prior frame', () => {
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
  ];
  const folder = createFolder(seed);
  const before = folder.messages();

  const delta = (seq: number, text: string): StreamItem =>
    ({
      stream: 'agent',
      seq,
      at: 1000 + seq,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'text.delta', text },
    }) as StreamItem;

  // Three deltas hitting the same seeded message in one batch.
  folder.applyBatch([delta(12, ' a'), delta(13, ' b'), delta(14, ' c')]);
  const after = folder.messages();

  assert.equal(after[0], before[0], 'untouched message keeps identity through the batch');
  assert.notEqual(after[1], before[1], 'touched message is cloned (once) for the batch');
  assert.deepEqual(before[1]?.blocks, [{ type: 'text', text: 'Checking' }], 'prior frame not mutated');
  assert.deepEqual(after[1]?.blocks, [{ type: 'text', text: 'Checking a b c' }]);

  // A second batch (after a `messages()` frame boundary) clones again.
  folder.applyBatch([delta(15, '!')]);
  const next = folder.messages();
  assert.notEqual(next[1], after[1], 'next frame produces a fresh shell');
  assert.deepEqual(
    after[1]?.blocks,
    [{ type: 'text', text: 'Checking a b c' }],
    'previous frame still intact',
  );
  assert.deepEqual(next[1]?.blocks, [{ type: 'text', text: 'Checking a b c!' }]);

  // Empty batch is a no-op that preserves every reference.
  folder.applyBatch([]);
  const settled = folder.messages();
  assert.equal(settled[0], next[0]);
  assert.equal(settled[1], next[1]);
});

test('applyBatch applies session.rolledBack mid-batch and keeps folding after it', () => {
  const folder = createFolder([]);
  folder.applyBatch([
    {
      stream: 'runtime',
      seq: 1,
      at: 100,
      sessionId: 'ses_1',
      event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'first' },
    },
    {
      stream: 'agent',
      seq: 2,
      at: 101,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'text.delta', text: 'answer 1' },
    },
    {
      stream: 'runtime',
      seq: 3,
      at: 102,
      sessionId: 'ses_1',
      event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_2', text: 'second' },
    },
    {
      stream: 'agent',
      seq: 4,
      at: 103,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_2',
      event: { type: 'text.delta', text: 'answer 2' },
    },
    {
      stream: 'runtime',
      seq: 5,
      at: 104,
      sessionId: 'ses_1',
      event: { type: 'session.rolledBack', sessionId: 'ses_1', turnId: 'turn_2' },
    },
    {
      stream: 'runtime',
      seq: 6,
      at: 105,
      sessionId: 'ses_1',
      event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_3', text: 'third' },
    },
    {
      stream: 'agent',
      seq: 7,
      at: 106,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_3',
      event: { type: 'text.delta', text: 'answer 3' },
    },
  ]);

  const remaining = folder.messages();
  assert.deepEqual(
    remaining.map((m) => m.turnId),
    ['turn_1', 'turn_1', 'turn_3', 'turn_3'],
    'rolled-back turn_2 is cut; turn_3 after it still folds',
  );
});

test('applyBatch folds tool call/progress/result for one id into a single block', () => {
  const folder = createFolder([]);
  folder.applyBatch([
    {
      stream: 'runtime',
      seq: 1,
      at: 100,
      sessionId: 'ses_1',
      event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'run it' },
    },
    {
      stream: 'agent',
      seq: 2,
      at: 101,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'tool.call', id: 'tc_1', name: 'read_file', input: { path: '/tmp/a.txt' } },
    },
    {
      stream: 'agent',
      seq: 3,
      at: 102,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'tool.progress', id: 'tc_1', output: 'half' },
    },
    {
      stream: 'agent',
      seq: 4,
      at: 103,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'tool.progress', id: 'tc_1', output: 'way' },
    },
    {
      stream: 'agent',
      seq: 5,
      at: 104,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'tool.result', id: 'tc_1', name: 'read_file', status: 'ok', result: 'done' },
    },
  ]);

  const toolBlocks = folder.messages().flatMap((m) => m.blocks.filter((b) => b.type === 'tool_call'));
  assert.equal(toolBlocks.length, 1, 'one tool block per tool id, not one per event');
  const [tool] = toolBlocks;
  assert.ok(tool?.type === 'tool_call' && tool.status === 'ok' && tool.result === 'done');
  assert.ok(tool?.type === 'tool_call' && tool.output === 'halfway', 'progress output accumulated in-batch');
});

test('applyBatch does not abort the batch on a plugin item', () => {
  const folder = createFolder([]);
  folder.applyBatch([
    {
      stream: 'runtime',
      seq: 1,
      at: 100,
      sessionId: 'ses_1',
      event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'hi' },
    },
    {
      stream: 'plugin',
      seq: 2,
      at: 101,
      sessionId: 'ses_1',
      pluginId: 'demo-plugin',
      event: { type: 'demo.ping', data: { n: 1 } },
    },
    {
      stream: 'agent',
      seq: 3,
      at: 102,
      sessionId: 'ses_1',
      adapterId: 'demo',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'text.delta', text: 'answer' },
    },
  ]);

  assert.deepEqual(
    folder
      .messages()
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'text')
      .map((b) => (b.type === 'text' ? b.text : '')),
    ['hi', 'answer'],
    'items after the plugin item still fold',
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

test('optimistic local echo is reconciled by the matching prompt.submitted', () => {
  const folder = createFolder([]);
  const localId = folder.appendLocalUserMessage('ses_1', 'hello there', [
    { id: 'att_1', name: 'a.txt', mediaType: 'text/plain' },
  ]);
  assert.ok(localId.startsWith('local_'));
  let messages = folder.messages();
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.role, 'user');
  assert.deepEqual(messages[0]?.blocks, [{ type: 'text', text: 'hello there' }]);
  assert.deepEqual(messages[0]?.attachments, [{ id: 'att_1', name: 'a.txt', mediaType: 'text/plain' }]);

  folder.apply({
    stream: 'runtime',
    seq: 5,
    at: 2000,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'hello there' },
  });

  messages = folder.messages();
  assert.equal(messages.length, 1, 'server echo replaces the local bubble, no duplicate');
  assert.equal(messages[0]?.id, 'msg_5');
  assert.equal(messages[0]?.seq, 5);
});

test('optimistic local echo discards cleanly and non-matching submits keep it', () => {
  const folder = createFolder([]);
  const id = folder.appendLocalUserMessage('ses_1', 'draft text');
  assert.equal(folder.discardLocalMessage(id), true);
  assert.equal(folder.messages().length, 0);
  assert.equal(folder.discardLocalMessage(id), false, 'second discard is a no-op');

  const kept = folder.appendLocalUserMessage('ses_1', 'from another tab');
  folder.apply({
    stream: 'runtime',
    seq: 9,
    at: 3000,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_9', text: 'different text' },
  });
  const messages = folder.messages();
  assert.equal(messages.length, 2, 'unrelated optimistic echo is untouched');
  assert.equal(messages[0]?.id, kept);
  assert.equal(messages[1]?.id, 'msg_9');
});

test('attachment-only optimistic echo reconciles by clientRequestId (server sends synthetic text)', () => {
  const folder = createFolder([]);
  // Local bubble: empty text + attachment. The server substitutes
  // 'See attached.' for the empty prompt, so text equality can never match.
  folder.appendLocalUserMessage(
    'ses_1',
    '',
    [{ id: 'att_1', name: 'diagram.png', mediaType: 'image/png' }],
    'req_1',
  );
  folder.apply({
    stream: 'runtime',
    seq: 7,
    at: 2000,
    sessionId: 'ses_1',
    event: {
      type: 'prompt.submitted',
      sessionId: 'ses_1',
      turnId: 'turn_1',
      text: 'See attached.',
      clientRequestId: 'req_1',
    },
  });
  const messages = folder.messages();
  assert.equal(messages.length, 1, 'no duplicate optimistic + authoritative bubble');
  assert.equal(messages[0]?.id, 'msg_7');
  assert.deepEqual(messages[0]?.blocks, [{ type: 'text', text: 'See attached.' }]);
});

test('attachment-only optimistic echo reconciles without an id via synthetic-text shape', () => {
  const folder = createFolder([]);
  folder.appendLocalUserMessage('ses_1', '', [{ id: 'att_1', name: 'notes.txt', mediaType: 'text/plain' }]);
  folder.apply({
    stream: 'runtime',
    seq: 8,
    at: 2000,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'See attached.' },
  });
  const messages = folder.messages();
  assert.equal(messages.length, 1, 'legacy attachment-only echo still reconciles');
  assert.equal(messages[0]?.id, 'msg_8');
});

test('attachment fingerprint reconciles a legacy echo whose text was transformed', () => {
  const folder = createFolder([]);
  folder.appendLocalUserMessage('ses_1', 'look at this', [
    { id: 'att_9', name: 'a.txt', mediaType: 'text/plain' },
  ]);
  const item: StreamItem = {
    stream: 'runtime',
    seq: 11,
    at: 2000,
    sessionId: 'ses_1',
    event: { type: 'prompt.submitted', sessionId: 'ses_1', turnId: 'turn_1', text: 'rewritten by a hook' },
  };
  // The server decorates live items with the prompt's attachments beyond the
  // protocol event shape; mirror that decoration here.
  Object.assign(item.event, { attachments: [{ id: 'att_9', name: 'a.txt', mediaType: 'text/plain' }] });
  folder.apply(item);
  const messages = folder.messages();
  assert.equal(messages.length, 1, 'matching attachment fingerprint wins over differing text');
  assert.equal(messages[0]?.id, 'msg_11');
});

test('session-reference digest prompt reconciles by clientRequestId, not composed text', () => {
  const folder = createFolder([]);
  // Local bubble carries the client-composed text (token + prose); the server
  // strips the token line and prepends a recall digest.
  folder.appendLocalUserMessage('ses_1', 'Ask about @session:Fix-the-auth-bug now', undefined, 'req_digest');
  folder.apply({
    stream: 'runtime',
    seq: 12,
    at: 2000,
    sessionId: 'ses_1',
    event: {
      type: 'prompt.submitted',
      sessionId: 'ses_1',
      turnId: 'turn_1',
      text: '[Referenced session ses_42 (beta)]\nprior summary\n\nAsk about now',
      clientRequestId: 'req_digest',
    },
  });
  const messages = folder.messages();
  assert.equal(messages.length, 1, 'digest-transformed prompt does not duplicate');
  assert.equal(messages[0]?.id, 'msg_12');
});

test('hook-rewritten prompt text reconciles by clientRequestId', () => {
  const folder = createFolder([]);
  folder.appendLocalUserMessage('ses_1', 'original wording', undefined, 'req_hook');
  folder.apply({
    stream: 'runtime',
    seq: 13,
    at: 2000,
    sessionId: 'ses_1',
    event: {
      type: 'prompt.submitted',
      sessionId: 'ses_1',
      turnId: 'turn_1',
      text: 'rewritten by session.beforePrompt',
      clientRequestId: 'req_hook',
    },
  });
  const messages = folder.messages();
  assert.equal(messages.length, 1, 'hook-rewritten prompt does not duplicate');
  assert.equal(messages[0]?.id, 'msg_13');
});

test('an echoed clientRequestId never reconciles a different local bubble by text', () => {
  const folder = createFolder([]);
  const kept = folder.appendLocalUserMessage('ses_1', 'continue', undefined, 'req_mine');
  // Same text, different submission (e.g. another tab): the id decides, so
  // the local bubble survives until ITS echo arrives.
  folder.apply({
    stream: 'runtime',
    seq: 14,
    at: 2000,
    sessionId: 'ses_1',
    event: {
      type: 'prompt.submitted',
      sessionId: 'ses_1',
      turnId: 'turn_2',
      text: 'continue',
      clientRequestId: 'req_other_tab',
    },
  });
  const messages = folder.messages();
  assert.equal(messages.length, 2, 'foreign submission leaves the local bubble untouched');
  assert.equal(messages[0]?.id, kept);
  assert.equal(messages[0]?.clientRequestId, 'req_mine');
  assert.equal(messages[1]?.id, 'msg_14');
});

test('a foreign clientRequestId colliding with the synthetic local seq still appends the server message', () => {
  const promptFolder = createFolder([]);
  const keptPrompt = promptFolder.appendLocalUserMessage('ses_1', 'continue', undefined, 'req_mine');
  promptFolder.apply({
    stream: 'runtime',
    seq: 1,
    at: 2000,
    sessionId: 'ses_1',
    event: {
      type: 'prompt.submitted',
      sessionId: 'ses_1',
      turnId: 'turn_1',
      text: 'continue',
      clientRequestId: 'req_other_tab',
    },
  });
  assert.deepEqual(
    promptFolder.messages().map((message) => message.id),
    [keptPrompt, 'msg_1'],
    'a local synthetic seq must not suppress the authoritative prompt',
  );

  const steerFolder = createFolder([]);
  const keptSteer = steerFolder.appendLocalUserMessage('ses_1', 'continue', undefined, 'req_mine');
  steerFolder.apply({
    stream: 'runtime',
    seq: 1,
    at: 2000,
    sessionId: 'ses_1',
    event: {
      type: 'steer.sent',
      sessionId: 'ses_1',
      turnId: 'turn_1',
      text: 'continue',
      clientRequestId: 'req_other_tab',
    },
  });
  assert.deepEqual(
    steerFolder.messages().map((message) => message.id),
    [keptSteer, 'msg_1'],
    'a local synthetic seq must not suppress the authoritative steer',
  );
});

test('steer.sent reconciles the optimistic echo by clientRequestId', () => {
  const folder = createFolder([]);
  folder.appendLocalUserMessage('ses_1', 'use the tests folder', undefined, 'req_steer');
  folder.apply({
    stream: 'runtime',
    seq: 15,
    at: 2000,
    sessionId: 'ses_1',
    event: {
      type: 'steer.sent',
      sessionId: 'ses_1',
      turnId: 'turn_1',
      text: 'use the tests folder (steered)',
      clientRequestId: 'req_steer',
    },
  });
  const messages = folder.messages();
  assert.equal(messages.length, 1, 'steered prompt does not duplicate');
  assert.equal(messages[0]?.id, 'msg_15');
});

test('optimistic and submitted user messages retain structured sessionMentions and syntheticText', () => {
  const folder = createFolder([]);
  const mention = { sessionId: 'ses_55', title: 'Pi Session Memory Issue', adapterId: 'pi' };
  folder.appendLocalUserMessage('ses_1', '', undefined, 'req_ref_only', {
    displayText: '',
    sessionMentions: [mention],
    syntheticText: true,
  });
  assert.deepEqual(folder.messages()[0]?.sessionMentions, [mention]);
  assert.equal(folder.messages()[0]?.syntheticText, true);

  folder.apply({
    stream: 'runtime',
    seq: 16,
    at: 3000,
    sessionId: 'ses_1',
    event: {
      type: 'prompt.submitted',
      sessionId: 'ses_1',
      turnId: 'turn_9',
      text: 'See referenced session.',
      clientRequestId: 'req_ref_only',
      sessionMentions: [mention],
      syntheticText: true,
    } as never,
  });
  const messages = folder.messages();
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.id, 'msg_16');
  assert.deepEqual(messages[0]?.sessionMentions, [mention]);
  assert.equal(messages[0]?.syntheticText, true);
});

test('usage emitted during a compaction stays before the outcome so the meter clears', () => {
  const folder = createFolder([]);
  const item = (seq: number, event: Record<string, unknown>) =>
    ({
      stream: 'agent',
      seq,
      at: 100 + seq,
      sessionId: 'ses_1',
      adapterId: 'opencode',
      parentSessionId: null,
      event,
    }) as unknown as StreamItem;

  folder.apply(item(1, { type: 'compaction', status: 'started' }));
  folder.apply(item(2, { type: 'usage', contextTokens: 698_951, contextWindow: 1_000_000 }));
  folder.apply(item(3, { type: 'compaction', status: 'completed' }));

  const blocks = folder.messages().flatMap((m) => m.blocks);
  const divider = blocks.at(-1);
  assert.equal(divider?.type, 'compaction', 'the completed divider follows mid-flight usage');
  assert.equal(divider?.type === 'compaction' ? divider.status : undefined, 'completed');

  // The session telemetry cleared contextTokens at completion; the transcript
  // must not resurrect the pre-compaction figure through measuredContext.
  const reading = liveContext(folder.messages(), false, { contextWindow: 1_000_000 });
  assert.deepEqual(reading, { contextWindow: 1_000_000 });
  assert.equal(contextDisplay(reading).compactLabel, '— / 1M');
});

test('prompt.dropped replaces the optimistic echo with a notice carrying the text', () => {
  const folder = createFolder([]);
  folder.appendLocalUserMessage('ses_1', 'then deploy', undefined, 'req_queued');
  const dropped = {
    stream: 'runtime' as const,
    seq: 7,
    at: 2000,
    sessionId: 'ses_1',
    event: {
      type: 'prompt.dropped' as const,
      sessionId: 'ses_1',
      text: 'then deploy',
      reason: 'the runtime restarted',
      clientRequestId: 'req_queued',
    },
  };
  folder.apply(dropped);
  folder.apply(dropped);

  const messages = folder.messages();
  assert.equal(messages.length, 1, 'the echo is gone and a replay adds nothing');
  assert.equal(messages[0]?.role, 'system');
  assert.deepEqual(messages[0]?.blocks, [
    {
      type: 'notice',
      level: 'warning',
      message: 'Queued prompt was not run (the runtime restarted):\nthen deploy',
    },
  ]);
});

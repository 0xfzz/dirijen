/**
 * Property-based invariants for the transcript projector (FR-9).
 *
 * The transcript is a pure projection of the ordered stream: replaying the
 * same items reproduces the same messages, deltas concatenate in arrival
 * order, option filters are exactly their documented selections, a tool
 * call/progress/result sequence folds into one block, and a rollback or a
 * new session cuts the projection instead of rewriting the log.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  AgentEvent,
  Block,
  Message,
  MessageRole,
  RuntimeEvent,
  StreamItem,
  ToolStatus,
} from '@dirijen/protocol';
import * as fc from 'fast-check';
import { project } from '../src/transcript.ts';
import { fcParams } from './setup-fc.ts';

const SESSION_ID = 'ses_property';
const AT_BASE = 1_800_000_000_000;

function agentItem(seq: number, event: AgentEvent): StreamItem {
  return {
    stream: 'agent',
    seq,
    at: AT_BASE + seq,
    sessionId: SESSION_ID,
    adapterId: 'synthetic',
    parentSessionId: null,
    event,
  };
}

function runtimeItem(seq: number, event: RuntimeEvent): StreamItem {
  return { stream: 'runtime', seq, at: AT_BASE + seq, sessionId: SESSION_ID, event };
}

interface Delta {
  kind: 'text' | 'thinking';
  text: string;
}

const deltaItems = (deltas: readonly Delta[]): StreamItem[] =>
  deltas.map(
    (delta, index) =>
      agentItem(
        index + 1,
        delta.kind === 'text'
          ? { type: 'text.delta', text: delta.text }
          : { type: 'thinking.delta', text: delta.text },
      ),
    fcParams,
  );

const joinedBlocks = (messages: readonly Message[], type: Delta['kind']): string =>
  messages
    .flatMap((message) => message.blocks)
    .filter((block): block is Extract<Block, { type: 'text' | 'thinking' }> => block.type === type)
    .map((block) => block.text)
    .join('');

const deltaArb = fc.array(
  fc.record({ kind: fc.constantFrom<Delta['kind']>('text', 'thinking'), text: fc.string() }),
  {
    minLength: 1,
    maxLength: 10,
  },
);

test('property: text and thinking deltas concatenate in arrival order', async () => {
  await fc.assert(
    fc.property(deltaArb, (deltas) => {
      const messages = project(deltaItems(deltas));
      assert.equal(messages.length, 1);
      assert.equal(messages[0]?.role, 'assistant');
      assert.equal(
        joinedBlocks(messages, 'text'),
        deltas
          .filter((d) => d.kind === 'text')
          .map((d) => d.text)
          .join(''),
      );
      assert.equal(
        joinedBlocks(messages, 'thinking'),
        deltas
          .filter((d) => d.kind === 'thinking')
          .map((d) => d.text)
          .join(''),
      );
    }),
    fcParams,
  );
});

test('property: projecting twice reproduces the thread, with no shared blocks', async () => {
  await fc.assert(
    fc.property(deltaArb, (deltas) => {
      const items = deltaItems(deltas);
      const first = project(items);
      const second = project(items);
      assert.deepEqual(second, first);

      const block = first[0]?.blocks[0];
      assert.ok(block !== undefined && (block.type === 'text' || block.type === 'thinking'));
      block.text += ' mutated';
      assert.deepEqual(project(items), second, 'mutating one projection cannot leak into a replay');
    }),
    fcParams,
  );
});

/** One prompt followed by deltas: the smallest stream with both roles. */
const mixedStreamArb = fc
  .tuple(
    fc.string(),
    fc.array(fc.record({ kind: fc.constantFrom<Delta['kind']>('text', 'thinking'), text: fc.string() }), {
      maxLength: 6,
    }),
  )
  .map(([prompt, deltas]): StreamItem[] => [
    runtimeItem(1, { type: 'prompt.submitted', sessionId: SESSION_ID, turnId: 'turn-1', text: prompt }),
    ...deltaItems(deltas).map((item, index) => ({ ...item, seq: index + 2 })),
  ]);

test('property: beforeSeq/afterSeq select exactly the items they document', async () => {
  await fc.assert(
    fc.property(
      mixedStreamArb,
      fc.integer({ min: 0, max: 12 }),
      fc.integer({ min: 0, max: 12 }),
      (items, before, after) => {
        assert.deepEqual(
          project(items, { beforeSeq: before }),
          project(items.filter((item) => item.seq < before)),
        );
        assert.deepEqual(
          project(items, { afterSeq: after }),
          project(items.filter((item) => item.seq > after)),
        );
      },
    ),
    fcParams,
  );
});

test('property: roles and limit select exactly what they document', async () => {
  await fc.assert(
    fc.property(
      mixedStreamArb,
      fc.array(fc.constantFrom<MessageRole>('user', 'assistant', 'tool', 'system'), {
        minLength: 1,
        maxLength: 2,
      }),
      fc.integer({ min: 0, max: 12 }),
      (items, roles, limit) => {
        const full = project(items);
        assert.deepEqual(
          project(items, { roles }),
          full.filter((message) => roles.includes(message.role)),
        );
        assert.deepEqual(project(items, { limit }), full.slice(full.length - Math.min(limit, full.length)));
      },
    ),
    fcParams,
  );
});

test('property: call + progress + result folds into one tool block', async () => {
  await fc.assert(
    fc.property(
      fc.string(),
      fc.array(fc.string(), { maxLength: 6 }),
      fc.constantFrom<ToolStatus>('ok', 'failed', 'declined'),
      fc.string(),
      (name, progress, status, result) => {
        const items: StreamItem[] = [
          agentItem(1, { type: 'tool.call', id: 'tool-1', name }),
          ...progress.map((output, index) =>
            agentItem(index + 2, { type: 'tool.progress', id: 'tool-1', output }),
          ),
          agentItem(progress.length + 2, { type: 'tool.result', id: 'tool-1', status, result }),
        ];

        const blocks = project(items)
          .flatMap((message) => message.blocks)
          .filter((block): block is Extract<Block, { type: 'tool_call' }> => block.type === 'tool_call');

        assert.equal(blocks.length, 1);
        assert.equal(blocks[0]?.id, 'tool-1');
        assert.equal(blocks[0]?.name, name);
        assert.equal(blocks[0]?.status, status);
        assert.equal(blocks[0]?.output ?? '', progress.join(''));
        assert.equal(blocks[0]?.result, result);
      },
    ),
    fcParams,
  );
});

test('property: a rollback cuts every message from the rolled-back turn on', async () => {
  await fc.assert(
    fc.property(
      fc.string(),
      fc.array(fc.string(), { maxLength: 4 }),
      fc.string(),
      fc.array(fc.string(), { maxLength: 4 }),
      (firstPrompt, firstChunks, secondPrompt, secondChunks) => {
        const items: StreamItem[] = [];
        let seq = 0;
        const push = (item: StreamItem) => items.push({ ...item, seq: ++seq });

        push(
          runtimeItem(0, {
            type: 'prompt.submitted',
            sessionId: SESSION_ID,
            turnId: 'turn-1',
            text: firstPrompt,
          }),
        );
        for (const text of firstChunks) push(agentItem(0, { type: 'text.delta', text }));

        const cutSeq = seq + 1;
        push(
          runtimeItem(0, {
            type: 'prompt.submitted',
            sessionId: SESSION_ID,
            turnId: 'turn-2',
            text: secondPrompt,
          }),
        );
        for (const text of secondChunks) push(agentItem(0, { type: 'text.delta', text }));
        push(runtimeItem(0, { type: 'session.rolledBack', sessionId: SESSION_ID, turnId: 'turn-2' }));

        const messages = project(items);
        assert.equal(
          messages.every((message) => message.seq < cutSeq),
          true,
        );
        assert.equal(
          joinedBlocks(
            messages.filter((m) => m.role === 'assistant'),
            'text',
          ),
          firstChunks.join(''),
        );
        assert.deepEqual(
          messages.filter((m) => m.role === 'user').flatMap((m) => m.blocks),
          [{ type: 'text', text: firstPrompt }],
        );
      },
    ),
    fcParams,
  );
});

test('property: a new session resets the projection', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.string(), { maxLength: 4 }),
      fc.array(fc.string(), { maxLength: 4 }),
      (before, after) => {
        const items: StreamItem[] = [];
        let seq = 0;
        const push = (item: StreamItem) => items.push({ ...item, seq: ++seq });

        for (const text of before) push(agentItem(0, { type: 'text.delta', text }));
        push(
          runtimeItem(0, {
            type: 'session.created',
            sessionId: SESSION_ID,
            adapterId: 'synthetic',
            parentSessionId: null,
            cwd: '/tmp',
          }),
        );
        const resetSeq = seq;
        for (const text of after) push(agentItem(0, { type: 'text.delta', text }));

        const messages = project(items);
        assert.equal(
          messages.every((message) => message.seq > resetSeq),
          true,
        );
        assert.equal(joinedBlocks(messages, 'text'), after.join(''));
      },
    ),
    fcParams,
  );
});

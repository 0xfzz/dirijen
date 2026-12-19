/**
 * A compaction is ONE story in the transcript: it starts, then it lands.
 *
 * The projector used to push a block per frame, so a harness that narrates both
 * ends produced two dividers — "Compacting context" followed by "Context
 * compacted" — and a harness that never sends the closing frame (or whose
 * operation was interrupted) left a permanent "compacting" line in a thread that
 * was not compacting anything. The fold is the fix, and these tests pin it.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, Block, StreamItem } from '@dirijen/protocol';
import { project } from '../src/transcript.ts';

function items(events: AgentEvent[]): StreamItem[] {
  return events.map(
    (event, index) =>
      ({
        adapterId: 'test',
        parentSessionId: null,
        sessionId: 'ses_fold',
        seq: index + 1,
        at: 1_800_000_000_000 + index,
        stream: 'agent',
        event,
      }) as StreamItem,
  );
}

const blocksOf = (events: AgentEvent[]): Block[] => project(items(events)).flatMap((m) => m.blocks);

const compactionBlocks = (events: AgentEvent[]): Block[] =>
  blocksOf(events).filter((block) => block.type === 'compaction');

test('started + completed folds into one block that keeps the outcome', () => {
  const blocks = compactionBlocks([
    { type: 'text.delta', text: 'before' },
    { type: 'compaction', status: 'started' },
    { type: 'compaction', status: 'completed', tokensBefore: 64_000, tokensAfter: 18_500 },
  ]);

  assert.deepEqual(blocks, [
    { type: 'compaction', status: 'completed', tokensBefore: 64_000, tokensAfter: 18_500 },
  ]);
});

test('a failure replaces the started block rather than stacking under it', () => {
  const blocks = compactionBlocks([
    { type: 'compaction', status: 'started' },
    { type: 'compaction', status: 'failed' },
  ]);

  assert.deepEqual(blocks, [{ type: 'compaction', status: 'failed' }]);
});

test('a terminal frame with no start of its own still lands as one block', () => {
  // Some wrappers report only the completion, and an interrupt can drop the start.
  const blocks = compactionBlocks([{ type: 'compaction', status: 'completed' }]);
  assert.deepEqual(blocks, [{ type: 'compaction', status: 'completed' }]);
});

test('two compactions in a row are two blocks, not one overwritten twice', () => {
  const blocks = compactionBlocks([
    { type: 'compaction', status: 'started' },
    { type: 'compaction', status: 'completed', tokensAfter: 10 },
    { type: 'turn.completed', stopReason: 'end_turn' },
    { type: 'compaction', status: 'started' },
    { type: 'compaction', status: 'completed', tokensAfter: 5 },
  ]);

  assert.deepEqual(blocks, [
    { type: 'compaction', status: 'completed', tokensAfter: 10 },
    { type: 'compaction', status: 'completed', tokensAfter: 5 },
  ]);
});

test('the fold lands in the message that opened it, wherever it currently sits', () => {
  const messages = project(
    items([
      { type: 'compaction', status: 'started' },
      // The operation is between turns: the mirror image is that the completion
      // can arrive after the main message was closed by a turn end.
      { type: 'turn.completed', stopReason: 'end_turn' },
      { type: 'compaction', status: 'completed', tokensAfter: 1_000 },
    ]),
  );

  const opened = messages.find((m) => m.blocks.some((b) => b.type === 'compaction'));
  assert.ok(opened !== undefined);
  assert.deepEqual(
    opened.blocks.filter((b) => b.type === 'compaction'),
    [{ type: 'compaction', status: 'completed', tokensAfter: 1_000 }],
    'the outcome updates the original block instead of opening a second one',
  );
  assert.equal(messages.flatMap((m) => m.blocks).filter((b) => b.type === 'compaction').length, 1);
});

test('usage reported while a compaction is in flight stays before the outcome block', () => {
  // Real harness sequence: compaction started -> usage_update (summarization
  // call / pre-compaction context) -> compaction completed. The mid-flight usage
  // must not sit after the completed divider, or a replay treats it as the
  // fresh post-compaction reading and the meter never clears.
  const blocks = blocksOf([
    { type: 'usage', contextTokens: 90_000, contextWindow: 1_000_000 },
    { type: 'compaction', status: 'started' },
    { type: 'usage', contextTokens: 698_951, contextWindow: 1_000_000 },
    { type: 'compaction', status: 'completed' },
  ]);
  const divider = blocks.at(-1);
  assert.equal(divider?.type, 'compaction', 'the outcome divider is the newest block');
  assert.equal(divider?.type === 'compaction' ? divider.status : undefined, 'completed');
  const midFlightUsage = blocks.findIndex((b) => b.type === 'usage' && b.contextTokens === 698_951);
  assert.ok(midFlightUsage >= 0 && midFlightUsage < blocks.length - 1, 'usage precedes the outcome');
});

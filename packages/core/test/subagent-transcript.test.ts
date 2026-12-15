/**
 * A subagent lifetime is ONE block in the transcript, however many times the
 * harness announces its start.
 *
 * A harness that reports a child as `created` and then `running` used to
 * stack two blocks: the projector overwrote its index with the second, so
 * the finish landed on it and the first block stayed `running` forever.
 * The fold pins the repeat onto the block the first announcement opened.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, StreamItem } from '../src/contract/events.ts';
import type { Block } from '../src/contract/message.ts';
import { project } from '../src/core/transcript.ts';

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

const subagentBlocks = (events: AgentEvent[]): Block[] =>
  project(items(events))
    .flatMap((m) => m.blocks)
    .filter((block) => block.type === 'subagent');

test('a repeated start folds into one block, and the finish lands on it', () => {
  const blocks = subagentBlocks([
    { type: 'subagent.started', agentId: 'child-1', title: 'List files' },
    { type: 'text.delta', text: 'working', agentId: 'child-1' },
    { type: 'subagent.started', agentId: 'child-1', title: 'List files in current directory' },
    { type: 'subagent.finished', agentId: 'child-1', status: 'ok' },
  ]);

  assert.deepEqual(blocks, [
    { type: 'subagent', agentId: 'child-1', title: 'List files in current directory', status: 'ok' },
  ]);
});

test('two children are two blocks', () => {
  const blocks = subagentBlocks([
    { type: 'subagent.started', agentId: 'child-1' },
    { type: 'subagent.started', agentId: 'child-2' },
    { type: 'subagent.finished', agentId: 'child-1', status: 'ok' },
  ]);

  assert.deepEqual(blocks, [
    { type: 'subagent', agentId: 'child-1', status: 'ok' },
    { type: 'subagent', agentId: 'child-2', status: 'running' },
  ]);
});

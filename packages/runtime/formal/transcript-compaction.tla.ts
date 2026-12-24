/**
 * DIRECT — exercises compaction folding and attention settlement in
 * `packages/runtime/src/transcript.ts` (`project` plus `compaction` and
 * `settleAttention` handlers).
 *
 * State: `items` (bounded event stream, ≤3), `nextSeq`, `phase`
 * (`idle|started|completed|failed|orphan|second`), `usedMidUsage`.
 * Bounds: at most 3 events; one turn `turn_1`; one compaction; tokens 100/50;
 * one attention request. No constraints or symmetry reductions.
 * Properties: start+outcome folds one block with the outcome and token counts;
 * a failure replaces the started block; mid-compaction usage sorts before the
 * outcome block; a completion without a start appends one completed block; a
 * second compaction after completion starts a new block; attention outcomes
 * settle existing attention blocks by request id.
 * Exclusions: persistence log replay, UI selection/copy isolation, other
 * transcript event families, nested tool/task/subagent indexes.
 */
import type { StreamItem } from '@dirijen/protocol';
import { project } from '../src/transcript.ts';

type AgentItem = Extract<StreamItem, { stream: 'agent' }>;
type Phase = 'idle' | 'started' | 'completed' | 'failed' | 'orphan' | 'second';

let items: StreamItem[] = [];
let nextSeq = 1;
let phase: Phase = 'idle';
let usedMidUsage = false;

const agent = (event: AgentItem['event']): StreamItem => ({
  stream: 'agent',
  seq: nextSeq,
  at: nextSeq,
  sessionId: 's1',
  adapterId: 'a1',
  parentSessionId: null,
  turnId: 'turn_1',
  event,
});
const add = (event: AgentItem['event']): void => {
  items = [...items, agent(event)];
  nextSeq += 1;
};

export const startCompaction = () => {
  if (items.length >= 3 || (phase !== 'idle' && phase !== 'completed')) return;
  add({ type: 'compaction', status: 'started', tokensBefore: 100 });
  phase = phase === 'completed' ? 'second' : 'started';
};

export const midUsage = () => {
  if (phase !== 'started' || items.length >= 3 || usedMidUsage) return;
  add({ type: 'usage', contextTokens: 75, contextWindow: 200 });
  usedMidUsage = true;
};

export const finishCompaction = (status: 'completed' | 'failed') => {
  if (phase !== 'started' || items.length >= 2) return;
  add({ type: 'compaction', status, tokensBefore: 100, tokensAfter: status === 'completed' ? 50 : 100 });
  phase = status;
};

export const finishWithoutStart = () => {
  if (phase !== 'idle' || items.length >= 3) return;
  add({ type: 'compaction', status: 'completed', tokensBefore: 10, tokensAfter: 5 });
  phase = 'orphan';
};

const projected = () => project(items);

const compactionBlocks = () => {
  const out: Extract<import('@dirijen/protocol').Block, { type: 'compaction' }>[] = [];
  for (const message of projected()) {
    for (const block of message.blocks) {
      if (block.type === 'compaction') out.push(block);
    }
  }
  return out;
};

export const startAndFinishFoldIntoOneBlock = () => {
  if (phase !== 'completed' && phase !== 'failed') return true;
  const blocks = compactionBlocks();
  if (blocks.length !== 1) return false;
  const block = blocks[0];
  if (block === undefined) return false;
  return (
    block.status === phase &&
    block.tokensBefore === 100 &&
    (phase === 'completed' ? block.tokensAfter === 50 : block.tokensAfter === 100)
  );
};

export const outcomeSortsAfterMidCompactionUsage = () => {
  if (phase !== 'completed' && phase !== 'failed') return true;
  if (!usedMidUsage) return true;
  for (const message of projected()) {
    let usageAt = -1;
    let compactionAt = -1;
    for (let i = 0; i < message.blocks.length; i += 1) {
      const block = message.blocks[i];
      if (block?.type === 'usage') usageAt = i;
      if (block?.type === 'compaction') compactionAt = i;
    }
    if (usageAt >= 0 && compactionAt >= 0 && compactionAt < usageAt) return false;
  }
  return true;
};

export const completionWithoutStartAppendsOneBlock = () => {
  if (phase !== 'orphan') return true;
  const blocks = compactionBlocks();
  return blocks.length === 1 && blocks[0]?.status === 'completed' && blocks[0]?.tokensAfter === 5;
};

export const secondStartCreatesSecondBlock = () => {
  if (phase !== 'second') return true;
  return compactionBlocks().length === 2;
};

export const attentionOutcomeSettlesExistingBlock = () => {
  if (items.length !== 0 && phase !== 'idle') return true;
  const request: AgentItem['event'] = {
    type: 'permission.request',
    request: {
      id: 'r1',
      sessionId: 's1',
      generation: 1,
      kind: 'permission',
      title: 't',
      createdAt: 1,
      canDefer: true,
    },
  };
  const answer = {
    stream: 'runtime',
    seq: nextSeq,
    at: nextSeq,
    sessionId: 's1',
    event: {
      type: 'attention.answered',
      sessionId: 's1',
      requestId: 'r1',
      outcome: { type: 'approved' },
      by: 'user',
    },
  } as StreamItem;
  const messages = project([agent(request), answer]);
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type === 'attention' && block.requestId === 'r1') return block.outcome?.type === 'approved';
    }
  }
  return false;
};

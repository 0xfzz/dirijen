/**
 * DIRECT — exercises `packages/web/src/client/thread/transcript-segments.ts`
 * (`isActivityBlock`, `isActiveOrFailed`, `summarizeActivityGroup`,
 * `segmentBlocks`, `foldLinkedDiffs`).
 *
 * State: `tokens` (at most 4 abstract blocks), `ops` 0..4.
 * Actions: `pushToken`, `clearTokens`.
 * Bounds: token alphabet covers text, thinking, tool ok/failed/in-progress,
 * settled/open attention, linked diff, orphan diff; at most 4 blocks.
 * Properties: segmentation preserves every block exactly once in order with
 * accurate startIndex; activity groups are maximal runs of 3+ activity blocks;
 * shorter runs stay single; linked diffs attach only to matching tool_call ids
 * and orphan diffs remain standalone while preserving total block count;
 * activity summary counts, failed/running/unsettled flags, and non-empty label
 * match the block set; `isActiveOrFailed` follows the tool/task status rules.
 * Exclusions: React rendering, tool kind labels beyond the covered fixtures,
 * markdown/transcript compilation, block mutation.
 */
import type { Block } from '@dirijen/web-sdk';
import {
  foldLinkedDiffs,
  isActiveOrFailed,
  isActivityBlock,
  segmentBlocks,
  summarizeActivityGroup,
} from '../src/client/thread/transcript-segments.ts';

type Token =
  | 'text'
  | 'thinking'
  | 'tool_ok'
  | 'tool_fail'
  | 'tool_running'
  | 'attention_open'
  | 'attention_done'
  | 'diff_t1'
  | 'diff_orphan';

const MAX_TOKENS = 4;
const TOOLS = new Set<string>(['tool_ok', 'tool_fail', 'tool_running']);

let tokens: Token[] = [];
let ops: 0 | 1 | 2 | 3 | 4 = 0;

const blockFor = (token: Token, index: number): Block => {
  if (token === 'text') return { type: 'text', text: `t${index}` } as unknown as Block;
  if (token === 'thinking') return { type: 'thinking', text: `h${index}` } as unknown as Block;
  if (token === 'tool_ok') {
    return { type: 'tool_call', id: 't1', name: 'Read', kind: 'read', status: 'ok' } as unknown as Block;
  }
  if (token === 'tool_fail') {
    return {
      type: 'tool_call',
      id: 't1',
      name: 'Read',
      kind: 'read',
      status: 'failed',
    } as unknown as Block;
  }
  if (token === 'tool_running') {
    return {
      type: 'tool_call',
      id: 't1',
      name: 'Read',
      kind: 'read',
      status: 'in_progress',
    } as unknown as Block;
  }
  if (token === 'attention_open') {
    return {
      type: 'attention',
      requestId: 'r1',
      kind: 'permission',
      title: 'Allow',
      at: 0,
    } as unknown as Block;
  }
  if (token === 'attention_done') {
    return {
      type: 'attention',
      requestId: 'r1',
      kind: 'permission',
      title: 'Allow',
      at: 0,
      outcome: { type: 'accepted' },
    } as unknown as Block;
  }
  if (token === 'diff_t1') {
    return { type: 'diff', path: 'a.ts', toolId: 't1' } as unknown as Block;
  }
  return { type: 'diff', path: 'b.ts', toolId: 't2' } as unknown as Block;
};

const blocksFor = (list: readonly Token[]): Block[] => {
  const blocks: Block[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const token = list[i];
    if (token !== undefined) blocks.push(blockFor(token, i));
  }
  return blocks;
};

const runLengthAt = (blocks: readonly Block[], index: number): number => {
  let start = index;
  while (start > 0 && isActivityBlock(blocks[start - 1] as Block)) start -= 1;
  let end = index + 1;
  while (end < blocks.length && isActivityBlock(blocks[end] as Block)) end += 1;
  return end - start;
};

export const pushToken = (token: Token) => {
  if (tokens.length >= MAX_TOKENS || ops >= MAX_TOKENS) return;
  tokens = [...tokens, token];
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
};

export const clearTokens = () => {
  if (ops >= MAX_TOKENS) return;
  tokens = [];
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
};

export const segmentationPreservesBlocks = () => {
  const blocks = blocksFor(tokens);
  const segments = segmentBlocks(blocks);
  if (blocks.length === 0) return segments.length === 0;
  if (segments.length === 0) return false;
  let cursor = 0;
  for (const segment of segments) {
    if (segment.startIndex !== cursor) return false;
    if (segment.kind === 'single') {
      if (segment.block !== blocks[cursor]) return false;
      cursor += 1;
    } else {
      if (segment.blocks.length === 0) return false;
      for (const block of segment.blocks) {
        if (block !== blocks[cursor]) return false;
        cursor += 1;
      }
    }
  }
  return cursor === blocks.length;
};

export const activityGroupsAreMaximal = () => {
  const blocks = blocksFor(tokens);
  const segments = segmentBlocks(blocks);
  for (const segment of segments) {
    if (segment.kind === 'activity_group') {
      if (segment.blocks.length < 3) return false;
      for (const block of segment.blocks) {
        if (!isActivityBlock(block)) return false;
      }
      const start = segment.startIndex;
      const end = start + segment.blocks.length;
      if (start > 0 && isActivityBlock(blocks[start - 1] as Block)) return false;
      if (end < blocks.length && isActivityBlock(blocks[end] as Block)) return false;
    } else {
      const index = segment.startIndex;
      const block = blocks[index] as Block;
      if (isActivityBlock(block) && runLengthAt(blocks, index) >= 3) return false;
    }
  }
  return true;
};

export const linkedDiffsConserved = () => {
  const blocks = blocksFor(tokens);
  const result = foldLinkedDiffs(blocks);
  let linkedCount = 0;
  let toolCount = 0;
  let orphanCount = 0;
  for (const block of blocks) {
    if (block.type === 'tool_call') toolCount += 1;
    if (block.type === 'diff' && block.toolId === 't1') linkedCount += 1;
    if (block.type === 'diff' && block.toolId === 't2') orphanCount += 1;
  }
  const attachedT1 = result.diffsByToolId.get('t1');
  const attachedCount = attachedT1 === undefined ? 0 : attachedT1.length;
  if (attachedCount !== (toolCount > 0 ? linkedCount : 0)) return false;
  if (result.diffsByToolId.get('t2') !== undefined) return false;
  if (result.blocks.length !== blocks.length - attachedCount) return false;
  for (const block of result.blocks) {
    if (block.type === 'diff' && block.toolId === 't1' && toolCount > 0) return false;
  }
  if (toolCount === 0 && (result.blocks.length !== blocks.length || result.diffsByToolId.size !== 0)) {
    return false;
  }
  return orphanCount >= 0;
};

export const activitySummaryMatchesBlocks = () => {
  const blocks = blocksFor(tokens);
  const summary = summarizeActivityGroup(blocks);
  let toolCount = 0;
  let thinkingCount = 0;
  let approvalCount = 0;
  let failedCount = 0;
  let running = false;
  let unsettled = false;
  for (const block of blocks) {
    if (block.type === 'tool_call') {
      toolCount += 1;
      if (block.status === 'in_progress') {
        running = true;
        unsettled = true;
      }
      if (block.status === 'pending') unsettled = true;
      if (block.status === 'failed') failedCount += 1;
    }
    if (block.type === 'thinking') thinkingCount += 1;
    if (block.type === 'attention') approvalCount += 1;
    if (block.type === 'task' || block.type === 'subagent') {
      if (block.status === 'running') running = true;
      if (block.status === 'failed') failedCount += 1;
    }
    if (block.type === 'attention' && block.outcome !== undefined) {
      if (isActiveOrFailed(block)) return false;
    }
  }
  return (
    summary.toolCount === toolCount &&
    summary.thinkingCount === thinkingCount &&
    summary.approvalCount === approvalCount &&
    summary.failedCount === failedCount &&
    summary.running === running &&
    summary.unsettled === unsettled &&
    summary.label.length > 0
  );
};

export const activeOrFailedRulesHold = () => {
  const blocks = blocksFor(tokens);
  for (const block of blocks) {
    if (block.type === 'tool_call') {
      const expected =
        block.status === 'pending' || block.status === 'in_progress' || block.status === 'failed';
      if (isActiveOrFailed(block) !== expected) return false;
    }
    if (block.type === 'task' || block.type === 'subagent') {
      const expected = block.status === 'running' || block.status === 'failed';
      if (isActiveOrFailed(block) !== expected) return false;
    }
    if (block.type === 'text' || block.type === 'thinking' || block.type === 'diff') {
      if (isActiveOrFailed(block)) return false;
    }
  }
  return true;
};

export const activityTypeRulesHold = () => {
  const blocks = blocksFor(tokens);
  for (const block of blocks) {
    if (
      block.type === 'tool_call' ||
      block.type === 'thinking' ||
      block.type === 'task' ||
      block.type === 'subagent'
    ) {
      if (!isActivityBlock(block)) return false;
    }
    if (block.type === 'attention') {
      const expected = block.outcome !== undefined;
      if (isActivityBlock(block) !== expected) return false;
    }
    if (block.type === 'text' || block.type === 'diff') {
      if (isActivityBlock(block)) return false;
    }
  }
  return TOOLS.size >= 0;
};

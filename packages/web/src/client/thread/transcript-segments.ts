/**
 * Pure transcript segmentation helpers.
 *
 * Kept out of `transcript-view.tsx` so the grouping rules (which runs of tool
 * calls collapse, which diff blocks belong to which tool call) are unit-testable
 * without mounting the view.
 */
import type { Block } from '@dirijen/web-sdk';

export const ACTIVITY_TYPES = new Set<Block['type']>(['tool_call', 'thinking', 'task', 'subagent']);

export type DiffBlock = Extract<Block, { type: 'diff' }>;

export function isActivityBlock(block: Block): boolean {
  return typeof block === 'object' && block !== null && ACTIVITY_TYPES.has(block.type);
}

export function isActiveOrFailed(block: Block): boolean {
  if (block.type === 'tool_call') {
    return block.status === 'pending' || block.status === 'in_progress' || block.status === 'failed';
  }
  if (block.type === 'task' || block.type === 'subagent') {
    return block.status === 'running' || block.status === 'failed';
  }
  return false;
}

export type Segment =
  | { kind: 'single'; block: Block; startIndex: number }
  | { kind: 'activity_group'; blocks: Block[]; startIndex: number };

/**
 * Group runs of 3+ consecutive activity blocks (tool calls, thinking, tasks)
 * so huge agent turns don't bury the conversation in 50+ identical rows.
 * Runs of 1-2 blocks stay directly visible.
 */
export function segmentBlocks(blocks: readonly Block[]): Segment[] {
  const segments: Segment[] = [];
  let i = 0;
  while (i < blocks.length) {
    const current = blocks[i] as Block;
    if (!isActivityBlock(current)) {
      segments.push({ kind: 'single', block: current, startIndex: i });
      i += 1;
      continue;
    }

    const start = i;
    const run: Block[] = [];
    while (i < blocks.length && isActivityBlock(blocks[i] as Block)) {
      run.push(blocks[i] as Block);
      i += 1;
    }

    if (run.length >= 3) {
      segments.push({ kind: 'activity_group', blocks: run, startIndex: start });
    } else {
      run.forEach((block, offset) => {
        segments.push({ kind: 'single', block, startIndex: start + offset });
      });
    }
  }
  return segments;
}

/**
 * Attach sibling `diff` blocks carrying a `toolId` to their owning `tool_call`
 * inside the same message so harnesses like Codex render diffs inside one card
 * while orphan/unlinked diffs remain standalone `DiffBlockView` cards.
 */
export function foldLinkedDiffs(blocks: readonly Block[]): {
  blocks: readonly Block[];
  diffsByToolId: Map<string, DiffBlock[]>;
} {
  const toolIds = new Set<string>();
  for (const block of blocks) {
    if (typeof block === 'object' && block !== null && block.type === 'tool_call') {
      toolIds.add(block.id);
    }
  }
  if (toolIds.size === 0) return { blocks, diffsByToolId: new Map() };

  const diffsByToolId = new Map<string, DiffBlock[]>();
  const filtered: Block[] = [];
  for (const block of blocks) {
    if (
      typeof block === 'object' &&
      block !== null &&
      block.type === 'diff' &&
      block.toolId !== undefined &&
      toolIds.has(block.toolId)
    ) {
      const existing = diffsByToolId.get(block.toolId);
      if (existing) existing.push(block);
      else diffsByToolId.set(block.toolId, [block]);
      continue;
    }
    filtered.push(block);
  }
  return diffsByToolId.size > 0 ? { blocks: filtered, diffsByToolId } : { blocks, diffsByToolId };
}

/**
 * Pure transcript segmentation helpers.
 *
 * Kept out of `transcript-view.tsx` so the grouping rules (which runs of tool
 * calls collapse, which diff blocks belong to which tool call) are unit-testable
 * without mounting the view.
 */
import type { Block } from '@dirijen/web-sdk';
import { resolvedKind, type ToolKind } from '../transcript/tool-call-summary.ts';

export const ACTIVITY_TYPES = new Set<Block['type']>(['tool_call', 'thinking', 'task', 'subagent']);

export type DiffBlock = Extract<Block, { type: 'diff' }>;

export function isActivityBlock(block: Block): boolean {
  if (typeof block !== 'object' || block === null) return false;
  if (ACTIVITY_TYPES.has(block.type)) return true;
  // Settled attention receipts (e.g. approved permissions) are audit history
  // like completed tool calls and should collapse with adjacent activity;
  // unsettled requests (outcome === undefined) stay standalone so they remain prominent.
  return block.type === 'attention' && block.outcome !== undefined;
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

export interface ActivitySummary {
  label: string;
  toolCount: number;
  thinkingCount: number;
  approvalCount: number;
  failedCount: number;
  running: boolean;
  unsettled: boolean;
}

const TOOL_KIND_SUMMARY_LABEL: Readonly<Record<ToolKind, string>> = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'shell',
  fetch: 'fetch',
  think: 'plan',
  other: 'other',
};

function formatToolBreakdown(tools: readonly Extract<Block, { type: 'tool_call' }>[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const label = TOOL_KIND_SUMMARY_LABEL[resolvedKind(tool.kind, tool.name)];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const entries = [...counts.entries()].filter(([label]) => label !== 'other').sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return '';
  const shown = entries.slice(0, 3).map(([label, count]) => `${count} ${label}`);
  return ` (${shown.join(', ')})`;
}

/** Build a concise, human-readable summary for a collapsed `ActivityGroup`. */
export function summarizeActivityGroup(blocks: readonly Block[]): ActivitySummary {
  const tools = blocks.filter((b): b is Extract<Block, { type: 'tool_call' }> => b.type === 'tool_call');
  const thinkingCount = blocks.filter((b) => b.type === 'thinking').length;
  const approvalCount = blocks.filter((b) => b.type === 'attention').length;
  const failedCount = blocks.filter((b) => 'status' in b && b.status === 'failed').length;
  const running = blocks.some(
    (b) =>
      (b.type === 'tool_call' && b.status === 'in_progress') ||
      ((b.type === 'task' || b.type === 'subagent') && b.status === 'running'),
  );
  const unsettled = blocks.some(
    (b) => b.type === 'tool_call' && (b.status === 'in_progress' || b.status === 'pending'),
  );

  const parts: string[] = [];
  if (tools.length > 0) {
    const breakdown = tools.length >= 3 ? formatToolBreakdown(tools) : '';
    parts.push(`${tools.length} tool${tools.length === 1 ? '' : 's'}${breakdown}`);
  }
  if (thinkingCount > 0) {
    parts.push(`${thinkingCount} thought${thinkingCount === 1 ? '' : 's'}`);
  }
  if (approvalCount > 0) {
    parts.push(`${approvalCount} approval${approvalCount === 1 ? '' : 's'}`);
  }
  const other = blocks.length - tools.length - thinkingCount - approvalCount;
  if (other > 0) {
    parts.push(`${other} step${other === 1 ? '' : 's'}`);
  }

  return {
    label: running
      ? 'Running steps'
      : unsettled
        ? 'Waiting on approval'
        : `Worked through ${parts.join(', ')}`,
    toolCount: tools.length,
    thinkingCount,
    approvalCount,
    failedCount,
    running,
    unsettled,
  };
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

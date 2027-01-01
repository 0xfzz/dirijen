/**
 * Pure transcript segmentation helpers.
 *
 * Kept out of `transcript-view.tsx` so the grouping rules (which runs of tool
 * calls collapse, which diff blocks belong to which tool call) are unit-testable
 * without mounting the view.
 */

import { type Block, finalizeToolBlockActivity, isMcpToolName, type ToolActivity } from '@dirijen/web-sdk';
import { isActiveOrFailedBlock, isActivityBlock } from '../transcript/block-metadata.ts';
import { resolvedKind } from '../transcript/tool-catalog.ts';
import { toolKindSummaryLabel, toolOperationSummaryLabel } from '../transcript/tool-descriptors.ts';
import { toolInputFileChanges, withCanonicalHints } from '../transcript/tool-input-changes.ts';

export { isActivityBlock };

export type DiffBlock = Extract<Block, { type: 'diff' }>;

export const isActiveOrFailed = isActiveOrFailedBlock;

export interface ActivitySummary {
  label: string;
  toolCount: number;
  thinkingCount: number;
  approvalCount: number;
  failedCount: number;
  running: boolean;
  unsettled: boolean;
}

function formatToolBreakdown(tools: readonly Extract<Block, { type: 'tool_call' }>[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const operation = tool.activity?.operation;
    const rawName = tool.activity?.nativeName ?? tool.name;
    const label =
      operation === 'mcp' || ((operation === undefined || operation === 'other') && isMcpToolName(rawName))
        ? 'mcp'
        : operation !== undefined
          ? toolOperationSummaryLabel(operation)
          : toolKindSummaryLabel(resolvedKind(tool.kind, tool.name));
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const entries = [...counts.entries()].filter(([label]) => label !== 'other').sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return '';
  const shown = entries.slice(0, 3).map(([label, count]) => `${count} ${label}`);
  return ` (${shown.join(', ')})`;
}

type ToolBlock = Extract<Block, { type: 'tool_call' }>;

const EDIT_OPERATIONS: ReadonlySet<string> = new Set(['edit', 'write', 'delete', 'move']);
const TEST_COMMAND = /\b(test|tests|vitest|jest|pytest|bun test)\b/i;

function toolOutputText(tool: ToolBlock): string {
  if (typeof tool.result === 'string') return tool.result;
  return tool.output ?? '';
}

/** Same canonical view the card renders, so the summary and the cards never disagree. */
function canonicalActivity(tool: ToolBlock): ToolActivity {
  return finalizeToolBlockActivity(withCanonicalHints(tool));
}

function changedPaths(tool: ToolBlock): string[] {
  const fromActivity = canonicalActivity(tool).changes?.map((change) => change.path) ?? [];
  return fromActivity.length > 0 ? fromActivity : toolInputFileChanges(tool).map((change) => change.path);
}

/** Sum of `N pass` counts a test runner printed, or undefined when none was printed. */
function passedTestCount(tools: readonly ToolBlock[]): number | undefined {
  let total: number | undefined;
  for (const tool of tools) {
    const match = /(\d+)\s+pass\b/i.exec(toolOutputText(tool));
    if (match?.[1] !== undefined) total = (total ?? 0) + Number(match[1]);
  }
  return total;
}

/**
 * Plain outcome for a settled run made only of edits and shell commands:
 * "Edited 1 file and ran 12 tests · All passed". Returns undefined for any other mix.
 */
function settledToolSummary(
  blocks: readonly Block[],
  tools: readonly ToolBlock[],
  failedCount: number,
): string | undefined {
  if (tools.length === 0 || tools.length !== blocks.length) return undefined;
  const edits = tools.filter((tool) => EDIT_OPERATIONS.has(canonicalActivity(tool).operation));
  const shells = tools.filter((tool) => canonicalActivity(tool).operation === 'shell');
  if (edits.length + shells.length !== tools.length) return undefined;

  const phrases: string[] = [];
  if (edits.length > 0) {
    const files = new Set(edits.flatMap(changedPaths)).size || edits.length;
    phrases.push(`Edited ${files} file${files === 1 ? '' : 's'}`);
  }
  if (shells.length > 0) {
    const testRuns = shells.filter((tool) => TEST_COMMAND.test(commandOf(tool)));
    const passed = passedTestCount(testRuns);
    if (testRuns.length > 0 && passed !== undefined) {
      phrases.push(`ran ${passed} test${passed === 1 ? '' : 's'}`);
    } else {
      const others = shells.length;
      phrases.push(`ran ${others} command${others === 1 ? '' : 's'}`);
    }
  }
  const outcome = failedCount > 0 ? `${failedCount} failed` : 'All passed';
  return `${phrases.join(' and ')} · ${outcome}`;
}

function commandOf(tool: ToolBlock): string {
  const subject = canonicalActivity(tool).subject;
  return subject?.type === 'command' ? subject.command : '';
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

  const settledSummary = running || unsettled ? undefined : settledToolSummary(blocks, tools, failedCount);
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
        : (settledSummary ?? `Worked through ${parts.join(', ')}`),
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
 * Group runs of 2+ consecutive activity blocks (tool calls, thinking, tasks)
 * so huge agent turns don't bury the conversation in 50+ identical rows.
 * A lone block stays directly visible. Token telemetry gets no segment of
 * its own (the reply's details carry it), though it still ends a run.
 */
export function segmentBlocks(blocks: readonly Block[]): Segment[] {
  const segments: Segment[] = [];
  let i = 0;
  while (i < blocks.length) {
    const current = blocks[i] as Block;
    if (current.type === 'usage') {
      i += 1;
      continue;
    }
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

    if (run.length >= 2) {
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
 * inside the same message so some harnesses render diffs inside one card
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

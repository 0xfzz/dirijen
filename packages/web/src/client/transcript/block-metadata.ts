/**
 * Pure block metadata (no React/UI imports): activity grouping, active/failure
 * classification, and virtual transcript height estimates keyed by `Block` type.
 *
 * Renderers are attached in `block-descriptors.ts`; segmentation and virtual
 * transcript modules import this module directly so formal models and pure
 * consumers never pull the UI component tree into their graph.
 */
import type { Block } from '@dirijen/web-sdk';
import { lookupDescriptor, lookupDescriptorOrUndefined } from './descriptor-utils.ts';

export type BlockOf<K extends Block['type']> = Extract<Block, { type: K }>;

export interface BlockMetadataFor<K extends Block['type']> {
  readonly type: K;
  /** Collapse into an activity group; function variant covers outcome-dependent attention. */
  readonly activityGroup: boolean | ((block: BlockOf<K>) => boolean);
  /** Active/failed status for activity summaries when this kind can be active. */
  readonly activeOrFailed?: (block: BlockOf<K>) => boolean;
  /** Estimated content height in px for the virtual transcript windower. */
  readonly estimateHeight: (block: BlockOf<K>) => number;
}

export type BlockMetadata = {
  [K in Block['type']]: BlockMetadataFor<K>;
}[Block['type']];

const CHARS_PER_LINE = 85;
const TEXT_LINE_PX = 21;

function estimatedLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  // A trailing newline renders no extra line, so it must not be counted.
  for (const segment of (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')) {
    lines += Math.max(1, Math.ceil(segment.length / CHARS_PER_LINE));
  }
  return lines;
}

const textLikeHeight = (text: string): number => estimatedLines(text) * TEXT_LINE_PX + 6;
const outputHeight = (base: number, cap: number, output: string | undefined): number =>
  base + Math.min(cap, estimatedLines(output ?? '') * 18);

export const BLOCK_METADATA: {
  readonly [K in Block['type']]: BlockMetadataFor<K>;
} = {
  text: {
    type: 'text',
    activityGroup: false,
    estimateHeight: (block) => textLikeHeight(block.text),
  },
  thinking: {
    type: 'thinking',
    activityGroup: true,
    estimateHeight: () => 32,
  },
  tool_call: {
    type: 'tool_call',
    activityGroup: true,
    activeOrFailed: (block) =>
      block.status === 'pending' || block.status === 'in_progress' || block.status === 'failed',
    estimateHeight: (block) => (block.status === 'in_progress' ? outputHeight(48, 320, block.output) : 36),
  },
  diff: {
    type: 'diff',
    activityGroup: false,
    estimateHeight: (block) => outputHeight(72, 640, block.unified),
  },
  subagent: {
    type: 'subagent',
    activityGroup: true,
    activeOrFailed: (block) => block.status === 'running' || block.status === 'failed',
    estimateHeight: () => 40,
  },
  task: {
    type: 'task',
    activityGroup: true,
    activeOrFailed: (block) => block.status === 'running' || block.status === 'failed',
    estimateHeight: (block) => outputHeight(56, 480, block.output),
  },
  compaction: {
    type: 'compaction',
    activityGroup: false,
    estimateHeight: () => 40,
  },
  notice: {
    type: 'notice',
    activityGroup: false,
    estimateHeight: (block) => 40 + estimatedLines(block.message) * TEXT_LINE_PX,
  },
  retry: {
    type: 'retry',
    activityGroup: false,
    estimateHeight: (block) => 40 + estimatedLines(block.reason) * TEXT_LINE_PX,
  },
  attention: {
    type: 'attention',
    // Settled receipts are a standalone transcript row, never folded into the activity group.
    activityGroup: false,
    estimateHeight: (block) => 88 + Math.min(320, estimatedLines(block.detail ?? '') * TEXT_LINE_PX),
  },
  plan: {
    type: 'plan',
    activityGroup: false,
    estimateHeight: (block) => 36 + block.steps.length * 20,
  },
  usage: {
    type: 'usage',
    activityGroup: false,
    estimateHeight: () => 40,
  },
  error: {
    type: 'error',
    activityGroup: false,
    estimateHeight: (block) => 40 + estimatedLines(block.message) * TEXT_LINE_PX,
  },
};

export function blockMetadataForType(type: string): BlockMetadata | undefined {
  return lookupDescriptorOrUndefined(BLOCK_METADATA, type);
}

export function blockMetadataForBlock(block: Block): BlockMetadata | undefined {
  if (typeof block !== 'object' || block === null || typeof block.type !== 'string') return undefined;
  return blockMetadataForType(block.type);
}

export function blockMetadata(type: Block['type']): BlockMetadata {
  return lookupDescriptor(BLOCK_METADATA, type, 'block type');
}

export function isActivityBlock(block: Block): boolean {
  if (typeof block !== 'object' || block === null) return false;
  const metadata = blockMetadataForBlock(block);
  if (metadata === undefined) return false;
  if (typeof metadata.activityGroup === 'function') {
    return (metadata.activityGroup as (value: never) => boolean)(block as never);
  }
  return metadata.activityGroup;
}

export function isActiveOrFailedBlock(block: Block): boolean {
  if (typeof block !== 'object' || block === null) return false;
  const metadata = blockMetadataForBlock(block);
  if (metadata === undefined || metadata.activeOrFailed === undefined) return false;
  return (metadata.activeOrFailed as (value: never) => boolean)(block as never);
}

export function estimateBlockHeight(block: Block): number {
  if (typeof block !== 'object' || block === null) return 48;
  const metadata = blockMetadataForBlock(block);
  if (metadata === undefined) return 48;
  return (metadata.estimateHeight as (value: never) => number)(block as never);
}

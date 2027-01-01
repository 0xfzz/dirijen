/**
 * One declarative descriptor table for transcript block kinds.
 *
 * Pure metadata (activity grouping, active/failure classification, height
 * estimates) lives in `block-metadata.ts`; this module attaches each block
 * kind's React renderer. `block-view.tsx` and `display/translators/blocks.tsx`
 * consume these full descriptors, while pure consumers/formal models import
 * `block-metadata.ts` without pulling UI components.
 */
import type {
  Block,
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
} from '@dirijen/web-sdk';
import type { ComponentType } from 'react';
import { AttentionBlockView } from './attention-block.tsx';
import { BLOCK_METADATA, type BlockMetadataFor, type BlockOf } from './block-metadata.ts';
import { CompactionBlockView } from './compaction-block.tsx';
import { lookupDescriptor, lookupDescriptorOrUndefined } from './descriptor-utils.ts';
import { DiffBlockView } from './diff-block.tsx';
import { ErrorBlockView } from './error-block.tsx';
import { NoticeBlockView } from './notice-block.tsx';
import { PlanBlockView } from './plan-block.tsx';
import { RetryBlockView } from './retry-block.tsx';
import { SubagentBlockView } from './subagent-block.tsx';
import { TaskBlockView } from './task-block.tsx';
import { TextBlockView } from './text-block.tsx';
import { ThinkingBlockView } from './thinking-block.tsx';
import { ToolCallBlockView } from './tool-call-block.tsx';
import { UsageBlockView } from './usage-block.tsx';

export type { BlockMetadata, BlockMetadataFor, BlockOf } from './block-metadata.ts';
export {
  BLOCK_METADATA,
  blockMetadata,
  blockMetadataForBlock,
  blockMetadataForType,
  estimateBlockHeight,
  isActiveOrFailedBlock,
  isActivityBlock,
} from './block-metadata.ts';

export type DiffBlock = Extract<Block, { type: 'diff' }>;

export interface BlockRendererProps<B extends Block = Block> {
  block: B;
  plain?: boolean;
  linkedDiffs?: readonly DiffBlock[] | undefined;
  /** The carrying message's timestamp; task blocks age themselves from it. */
  startedAt?: number | undefined;
  /** The session this block belongs to, for session-scoped recovery actions. */
  sessionId?: string | undefined;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
  coordinationTargets?: readonly MessageCoordinationTarget[] | undefined;
  /** Whether this block belongs to a live/newly arriving turn (gates entrance motion). */
  live?: boolean | undefined;
  /** Whether this specific block is the active trailing streaming block (e.g. live thinking preview). */
  activeStreaming?: boolean | undefined;
  /** Whether a failed block should auto-expand on initial mount (true for live/latest turn). */
  autoOpenFailed?: boolean | undefined;
  /** Stable arrival identity so remounts and streamed updates never replay motion. */
  appearKey?: string | undefined;
}

export interface BlockDescriptorFor<K extends Block['type']> extends BlockMetadataFor<K> {
  readonly render: ComponentType<BlockRendererProps<BlockOf<K>>>;
}

export type BlockDescriptor = {
  [K in Block['type']]: BlockDescriptorFor<K>;
}[Block['type']];

function withRender<K extends Block['type']>(
  metadata: BlockMetadataFor<K>,
  render: ComponentType<BlockRendererProps<BlockOf<K>>>,
): BlockDescriptorFor<K> {
  return { ...metadata, render };
}

export const BLOCK_DESCRIPTORS: {
  readonly [K in Block['type']]: BlockDescriptorFor<K>;
} = {
  text: withRender(BLOCK_METADATA.text, TextBlockView),
  thinking: withRender(BLOCK_METADATA.thinking, ThinkingBlockView),
  tool_call: withRender(BLOCK_METADATA.tool_call, ToolCallBlockView),
  diff: withRender(BLOCK_METADATA.diff, DiffBlockView),
  subagent: withRender(BLOCK_METADATA.subagent, SubagentBlockView),
  task: withRender(BLOCK_METADATA.task, TaskBlockView),
  compaction: withRender(BLOCK_METADATA.compaction, CompactionBlockView),
  notice: withRender(BLOCK_METADATA.notice, NoticeBlockView),
  retry: withRender(BLOCK_METADATA.retry, RetryBlockView),
  attention: withRender(BLOCK_METADATA.attention, AttentionBlockView),
  plan: withRender(BLOCK_METADATA.plan, PlanBlockView),
  usage: withRender(BLOCK_METADATA.usage, UsageBlockView),
  error: withRender(BLOCK_METADATA.error, ErrorBlockView),
};

/** The 13 variants of core's `Block` union, derived from the descriptor table. */
export const BLOCK_TYPES: readonly Block['type'][] = Object.keys(BLOCK_DESCRIPTORS) as Block['type'][];

export function blockDescriptor(type: Block['type']): BlockDescriptor {
  return lookupDescriptor(BLOCK_DESCRIPTORS, type, 'block type');
}

export function blockDescriptorForType(type: string): BlockDescriptor | undefined {
  return lookupDescriptorOrUndefined(BLOCK_DESCRIPTORS, type);
}

export function blockDescriptorForBlock(block: Block): BlockDescriptor | undefined {
  if (typeof block !== 'object' || block === null || typeof block.type !== 'string') return undefined;
  return blockDescriptorForType(block.type);
}

export {
  blockMetadata as blockDescriptorMetadata,
  blockMetadataForType as blockDescriptorMetadataForType,
} from './block-metadata.ts';

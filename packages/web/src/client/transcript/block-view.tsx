import type { Block } from '../../shared/api.ts';
import { AttentionBlockView } from './attention-block.tsx';
import { CompactionBlockView } from './compaction-block.tsx';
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
import { UnknownBlockView } from './unknown-block.tsx';
import { UsageBlockView } from './usage-block.tsx';

/**
 * The 13 variants of core's `Block` union, as data. Exported so a test can
 * assert every one has a renderer — the single most important property of the
 * transcript (PLAN §11, FR-6).
 */
export const BLOCK_TYPES = [
  'text',
  'thinking',
  'tool_call',
  'diff',
  'subagent',
  'task',
  'compaction',
  'notice',
  'retry',
  'attention',
  'plan',
  'usage',
  'error',
] as const satisfies readonly Block['type'][];

/**
 * The one place a block type is chosen. Exhaustive over the union, with a
 * `default` arm so a block type this build has never seen is *rendered as data*
 * rather than dropped or thrown (FR-6).
 */
export function BlockView({ block, plain = false }: { block: Block; plain?: boolean }) {
  // A block arrives off the wire, and the wire is not a type system: a malformed
  // payload (`null`, a bare string) must not take the whole thread down. Anything
  // that is not an object goes to the same renderer as an unknown type — shown as
  // data. This is the one guard the criterion "never crashes the thread" needs.
  if (typeof block !== 'object' || block === null) {
    return <UnknownBlockView block={block} />;
  }

  switch (block.type) {
    case 'text':
      return <TextBlockView block={block} plain={plain} />;
    case 'thinking':
      return <ThinkingBlockView block={block} />;
    case 'tool_call':
      return <ToolCallBlockView block={block} />;
    case 'diff':
      return <DiffBlockView block={block} />;
    case 'subagent':
      return <SubagentBlockView block={block} />;
    case 'task':
      return <TaskBlockView block={block} />;
    case 'compaction':
      return <CompactionBlockView block={block} />;
    case 'notice':
      return <NoticeBlockView block={block} />;
    case 'retry':
      return <RetryBlockView block={block} />;
    case 'attention':
      return <AttentionBlockView block={block} />;
    case 'plan':
      return <PlanBlockView block={block} />;
    case 'usage':
      return <UsageBlockView block={block} />;
    case 'error':
      return <ErrorBlockView block={block} />;
    default:
      return <UnknownBlockView block={block} />;
  }
}

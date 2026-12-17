import type { Block, MessagePromptReference, MessageSessionMention } from '@dirijen/web-sdk';
import type { DisplayInput } from '@dirijen/web-sdk/display';
import { type ComponentType, memo, useMemo } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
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

type DiffBlock = Extract<Block, { type: 'diff' }>;

type BlockRendererMap = {
  readonly [K in Block['type']]: ComponentType<{
    block: Extract<Block, { type: K }>;
    plain?: boolean;
    linkedDiffs?: readonly DiffBlock[] | undefined;
    /** The carrying message's timestamp; task blocks age themselves from it. */
    startedAt?: number | undefined;
    /** The session this block belongs to, for session-scoped recovery actions. */
    sessionId?: string | undefined;
    sessionMentions?: readonly MessageSessionMention[] | undefined;
    promptReferences?: readonly MessagePromptReference[] | undefined;
  }>;
};

export const BLOCK_RENDERERS: BlockRendererMap = {
  text: TextBlockView,
  thinking: ThinkingBlockView,
  tool_call: ToolCallBlockView,
  diff: DiffBlockView,
  subagent: SubagentBlockView,
  task: TaskBlockView,
  compaction: CompactionBlockView,
  notice: NoticeBlockView,
  retry: RetryBlockView,
  attention: AttentionBlockView,
  plan: PlanBlockView,
  usage: UsageBlockView,
  error: ErrorBlockView,
};

/**
 * Render a transcript `Block` using the typed `BLOCK_RENDERERS` map, with a
 * safe fallback to `UnknownBlockView` for malformed or future payloads.
 *
 * This is the built-in renderer that the priority-0 `transcript.block`
 * translator delegates to, so a plugin translator registered at priority > 0
 * can intercept, wrap, or replace any block kind.
 */
export function BuiltInBlockView({
  block,
  plain = false,
  linkedDiffs,
  startedAt,
  sessionId,
  sessionMentions,
  promptReferences,
}: {
  block: Block;
  plain?: boolean;
  linkedDiffs?: readonly DiffBlock[] | undefined;
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
}) {
  const Renderer = BLOCK_RENDERERS[block.type] as
    | ComponentType<{
        block: Block;
        plain?: boolean;
        linkedDiffs?: readonly DiffBlock[] | undefined;
        startedAt?: number | undefined;
        sessionId?: string | undefined;
        sessionMentions?: readonly MessageSessionMention[] | undefined;
        promptReferences?: readonly MessagePromptReference[] | undefined;
      }>
    | undefined;
  if (Renderer === undefined) {
    return <UnknownBlockView block={block} />;
  }
  return (
    <Renderer
      block={block}
      plain={plain}
      linkedDiffs={linkedDiffs}
      startedAt={startedAt}
      sessionId={sessionId}
      sessionMentions={sessionMentions}
      promptReferences={promptReferences}
    />
  );
}

/**
 * Route a transcript `Block` through the Unified Display Adapter, falling back
 * to the built-in renderer when no translator claims it (malformed / future
 * payloads). `plain` is carried in the display context.
 */
export const BlockView = memo(function BlockView({
  block,
  plain = false,
  linkedDiffs,
  startedAt,
  sessionId,
  sessionMentions,
  promptReferences,
}: {
  block: Block;
  plain?: boolean;
  linkedDiffs?: readonly DiffBlock[] | undefined;
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
}) {
  // A block arrives off the wire, and the wire is not a type system: a malformed
  // payload (`null`, a bare string) must not take the whole thread down.
  if (typeof block !== 'object' || block === null) {
    return <UnknownBlockView block={block} />;
  }
  return (
    <TranslatedBlockView
      block={block}
      plain={plain}
      linkedDiffs={linkedDiffs}
      startedAt={startedAt}
      sessionId={sessionId}
      sessionMentions={sessionMentions}
      promptReferences={promptReferences}
    />
  );
});

function TranslatedBlockView({
  block,
  plain,
  linkedDiffs,
  startedAt,
  sessionId,
  sessionMentions,
  promptReferences,
}: {
  block: Block;
  plain: boolean;
  linkedDiffs?: readonly DiffBlock[] | undefined;
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
}) {
  const input = useMemo<DisplayInput>(
    () => ({
      id: `block:${block.type}`,
      domain: 'transcript.block',
      kind: block.type,
      surface: 'transcript',
      payload: block,
      context: {
        compact: false,
        plain,
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(sessionMentions !== undefined ? { sessionMentions } : {}),
        ...(promptReferences !== undefined ? { promptReferences } : {}),
        ...(linkedDiffs !== undefined ? { linkedDiffs } : {}),
      },
    }),
    [block, linkedDiffs, plain, promptReferences, sessionId, sessionMentions, startedAt],
  );
  return (
    <DisplayTarget
      input={input}
      fallback={
        <BuiltInBlockView
          block={block}
          plain={plain}
          linkedDiffs={linkedDiffs}
          startedAt={startedAt}
          sessionId={sessionId}
          sessionMentions={sessionMentions}
          promptReferences={promptReferences}
        />
      }
    />
  );
}

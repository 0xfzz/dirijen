import type {
  Block,
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
} from '@dirijen/web-sdk';
import type { DisplayInput } from '@dirijen/web-sdk/display';
import { type ComponentType, memo, useMemo } from 'react';
import { DisplayTarget } from '../display/target.tsx';
import { BLOCK_DESCRIPTORS, type BlockRendererProps, blockDescriptorForBlock } from './block-descriptors.ts';
import { UnknownBlockView } from './unknown-block.tsx';

export { BLOCK_DESCRIPTORS, BLOCK_TYPES } from './block-descriptors.ts';

type DiffBlock = Extract<Block, { type: 'diff' }>;

type BlockRendererMap = {
  readonly [K in Block['type']]: ComponentType<BlockRendererProps<Extract<Block, { type: K }>>>;
};

/** Compatibility view of the descriptor table's renderers, derived from one source. */
export const BLOCK_RENDERERS: BlockRendererMap = Object.fromEntries(
  Object.entries(BLOCK_DESCRIPTORS).map(([type, descriptor]) => [type, descriptor.render]),
) as BlockRendererMap;

/**
 * Render a transcript `Block` using the descriptor table, with a safe fallback
 * to `UnknownBlockView` for malformed or future payloads.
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
  coordinationTargets,
  live,
  activeStreaming,
  autoOpenFailed,
  appearKey,
}: {
  block: Block;
  plain?: boolean;
  linkedDiffs?: readonly DiffBlock[] | undefined;
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
  coordinationTargets?: readonly MessageCoordinationTarget[] | undefined;
  live?: boolean | undefined;
  activeStreaming?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const descriptor = blockDescriptorForBlock(block);
  if (descriptor === undefined) {
    return <UnknownBlockView block={block} />;
  }
  const Renderer = descriptor.render as ComponentType<BlockRendererProps>;
  return (
    <Renderer
      block={block}
      plain={plain}
      linkedDiffs={linkedDiffs}
      startedAt={startedAt}
      sessionId={sessionId}
      sessionMentions={sessionMentions}
      promptReferences={promptReferences}
      coordinationTargets={coordinationTargets}
      live={live}
      activeStreaming={activeStreaming}
      autoOpenFailed={autoOpenFailed}
      appearKey={appearKey}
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
  coordinationTargets,
  live,
  activeStreaming,
  autoOpenFailed,
  appearKey,
}: {
  block: Block;
  plain?: boolean;
  linkedDiffs?: readonly DiffBlock[] | undefined;
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
  coordinationTargets?: readonly MessageCoordinationTarget[] | undefined;
  live?: boolean | undefined;
  activeStreaming?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
  appearKey?: string | undefined;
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
      coordinationTargets={coordinationTargets}
      live={live}
      activeStreaming={activeStreaming}
      autoOpenFailed={autoOpenFailed}
      appearKey={appearKey}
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
  coordinationTargets,
  live,
  activeStreaming,
  autoOpenFailed,
  appearKey,
}: {
  block: Block;
  plain: boolean;
  linkedDiffs?: readonly DiffBlock[] | undefined;
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  sessionMentions?: readonly MessageSessionMention[] | undefined;
  promptReferences?: readonly MessagePromptReference[] | undefined;
  coordinationTargets?: readonly MessageCoordinationTarget[] | undefined;
  live?: boolean | undefined;
  activeStreaming?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
  appearKey?: string | undefined;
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
        ...(coordinationTargets !== undefined ? { coordinationTargets } : {}),
        ...(linkedDiffs !== undefined ? { linkedDiffs } : {}),
        ...(live !== undefined ? { live } : {}),
        ...(activeStreaming !== undefined ? { activeStreaming } : {}),
        ...(autoOpenFailed !== undefined ? { autoOpenFailed } : {}),
        ...(appearKey !== undefined ? { appearKey } : {}),
      },
    }),
    [
      activeStreaming,
      appearKey,
      autoOpenFailed,
      block,
      linkedDiffs,
      live,
      plain,
      promptReferences,
      coordinationTargets,
      sessionId,
      sessionMentions,
      startedAt,
    ],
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
          coordinationTargets={coordinationTargets}
          live={live}
          activeStreaming={activeStreaming}
          autoOpenFailed={autoOpenFailed}
          appearKey={appearKey}
        />
      }
    />
  );
}

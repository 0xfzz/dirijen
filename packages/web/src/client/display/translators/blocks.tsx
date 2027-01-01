/**
 * Built-in transcript-block translator (priority 0).
 *
 * It renders each of the 13 `Block` types through the shared block descriptor
 * table, wrapped in a `custom` node — which makes the built-in transcript
 * renderer itself reachable through the adapter, so a plugin translator at a
 * higher priority can intercept, wrap, or replace any block kind.
 */
import type { Block } from '@dirijen/web-sdk';
import type { DisplayLinkedDiff, DisplayTranslator } from '@dirijen/web-sdk/display';
import type { ComponentType } from 'react';
import { type BlockRendererProps, blockDescriptorForType } from '../../transcript/block-descriptors.ts';

type BlockRendererPropsWithDisplayDiffs = Omit<BlockRendererProps, 'linkedDiffs'> & {
  readonly linkedDiffs?: readonly DisplayLinkedDiff[] | undefined;
};

export const transcriptBlockTranslator: DisplayTranslator = {
  id: 'builtin:transcript-block',
  pluginId: 'builtin',
  priority: 0,
  domains: ['transcript.block'],
  translate(input) {
    const block = input.payload as Block | null | undefined;
    if (typeof block !== 'object' || block === null || !('type' in block)) return null;

    const descriptor = blockDescriptorForType(block.type);
    if (descriptor === undefined) return null;
    const Renderer = descriptor.render as ComponentType<BlockRendererPropsWithDisplayDiffs>;

    const { context } = input;
    const plain = context.plain;
    const startedAt = typeof context.startedAt === 'number' ? context.startedAt : undefined;
    const sessionId = typeof context.sessionId === 'string' ? context.sessionId : undefined;
    return {
      id: input.id,
      sourcePluginId: 'builtin',
      body: {
        type: 'custom',
        render: () => (
          <Renderer
            block={block}
            {...(plain !== undefined ? { plain } : {})}
            {...(startedAt !== undefined ? { startedAt } : {})}
            {...(sessionId !== undefined ? { sessionId } : {})}
            {...(context.sessionMentions !== undefined ? { sessionMentions: context.sessionMentions } : {})}
            {...(context.promptReferences !== undefined
              ? { promptReferences: context.promptReferences }
              : {})}
            {...(context.coordinationTargets !== undefined
              ? { coordinationTargets: context.coordinationTargets }
              : {})}
            {...(context.linkedDiffs !== undefined ? { linkedDiffs: context.linkedDiffs } : {})}
          />
        ),
      },
    };
  },
};

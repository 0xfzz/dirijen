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

function pickDefined<T extends Record<string, unknown>>(entries: T): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(entries) as Array<keyof T>) {
    if (entries[key] !== undefined) out[key] = entries[key];
  }
  return out;
}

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
    const extraProps = pickDefined({
      plain: context.plain,
      startedAt: typeof context.startedAt === 'number' ? context.startedAt : undefined,
      sessionId: typeof context.sessionId === 'string' ? context.sessionId : undefined,
      sessionMentions: context.sessionMentions,
      promptReferences: context.promptReferences,
      coordinationTargets: context.coordinationTargets,
      linkedDiffs: context.linkedDiffs,
      live: context.live,
      activeStreaming: context.activeStreaming,
      autoOpenFailed: context.autoOpenFailed,
      appearKey: context.appearKey,
    });
    return {
      id: input.id,
      sourcePluginId: 'builtin',
      body: {
        type: 'custom',
        render: () => <Renderer block={block} {...extraProps} />,
      },
    };
  },
};

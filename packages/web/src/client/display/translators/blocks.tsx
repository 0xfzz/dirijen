/**
 * Built-in transcript-block translator (priority 0).
 *
 * It renders each of the 13 `Block` types through the existing `BLOCK_RENDERERS`
 * map, wrapped in a `custom` node — which makes the built-in transcript renderer
 * itself reachable through the adapter, so a plugin translator at a higher
 * priority can intercept, wrap, or replace any block kind.
 */
import type { Block } from '@dirijen/web-sdk';
import type { DisplayTranslator } from '@dirijen/web-sdk/display';
import type { ComponentType } from 'react';
import { BLOCK_RENDERERS } from '../../transcript/block-view.tsx';

export const transcriptBlockTranslator: DisplayTranslator = {
  id: 'builtin:transcript-block',
  pluginId: 'builtin',
  priority: 0,
  domains: ['transcript.block'],
  translate(input) {
    const block = input.payload as Block | null | undefined;
    if (typeof block !== 'object' || block === null || !('type' in block)) return null;

    const Renderer = BLOCK_RENDERERS[block.type] as
      | ComponentType<{ block: Block; plain?: boolean; startedAt?: number | undefined }>
      | undefined;
    if (Renderer === undefined) return null;

    const plain = input.context.plain;
    const startedAt = typeof input.context.startedAt === 'number' ? input.context.startedAt : undefined;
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
          />
        ),
      },
    };
  },
};

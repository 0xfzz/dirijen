/** Draws a block with its built-in renderer, for the display translator. */
import type { Block } from '@dirijen/web-sdk';
import type { DisplayLinkedDiff } from '@dirijen/web-sdk/display';
import type { ComponentType } from 'react';
import { type BlockRendererProps, blockDescriptorForType } from './block-descriptors.ts';

export type BuiltinBlockProps = Omit<BlockRendererProps, 'linkedDiffs' | 'block'> & {
  readonly block: Block;
  readonly linkedDiffs?: readonly DisplayLinkedDiff[] | undefined;
};

export function RenderedBlock(props: BuiltinBlockProps) {
  const Renderer = blockDescriptorForType(props.block.type)?.render as
    | ComponentType<BuiltinBlockProps>
    | undefined;
  return Renderer === undefined ? null : <Renderer {...props} />;
}

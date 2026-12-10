import type { Block } from '@dirijen/web-sdk';

type UsageBlock = Extract<Block, { type: 'usage' }>;

/** Token/cost telemetry lives in the context meter popover and Details inspector, not inline prose. */
export function UsageBlockView({ block: _block }: { block: UsageBlock }) {
  return null;
}

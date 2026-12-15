import type { Block } from '@dirijen/web-sdk';
import { formatUsageSummary } from '../lib/context-usage.ts';

type UsageBlock = Extract<Block, { type: 'usage' }>;

/**
 * Token telemetry for one turn, as a quiet line under the reply.
 *
 * These are token counts from THAT turn's reading — in a replayed transcript
 * a historical block is not the latest reading, and must not claim to be —
 * not the context window's occupancy bar (the composer meter) and not usage
 * LIMITS/quota (the meter popover's "Usage limits" section). A fieldless
 * block renders nothing rather than a confident zero.
 */
export function UsageBlockView({ block }: { block: UsageBlock }) {
  const summary = formatUsageSummary(block);
  if (summary === '') return null;
  return (
    <p data-block="usage" className="text-ui-2xs text-muted-foreground">
      Tokens: {summary}
    </p>
  );
}

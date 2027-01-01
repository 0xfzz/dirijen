import type { Block } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { formatUsageSummary } from '../lib/context-usage.ts';

type UsageBlock = Extract<Block, { type: 'usage' }>;

/**
 * Token telemetry for one turn as a quiet line. The thread does not show it
 * (`segmentBlocks` drops it; the reply's details carry the figures).
 *
 * These are token counts from THAT turn's reading — in a replayed transcript
 * a historical block is not the latest reading, and must not claim to be —
 * not the context window's occupancy bar (the composer meter) and not usage
 * LIMITS/quota (the meter popover's "Usage limits" section). A fieldless
 * block renders nothing rather than a confident zero.
 */
export function UsageBlockView({ block }: { block: UsageBlock }) {
  // A phone has one line for this: what went in, what came out, how full the context is.
  const compact = useCompactViewport();
  const summary = formatUsageSummary(
    compact
      ? {
          ...(block.inputTokens === undefined ? {} : { inputTokens: block.inputTokens }),
          ...(block.outputTokens === undefined ? {} : { outputTokens: block.outputTokens }),
          ...(block.contextTokens === undefined ? {} : { contextTokens: block.contextTokens }),
        }
      : block,
  );
  if (summary === '') return null;
  return (
    <p data-block="usage" className="type-caption text-muted-foreground max-compact:truncate">
      {compact ? summary : `Tokens: ${summary}`}
    </p>
  );
}

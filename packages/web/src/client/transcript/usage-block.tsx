import type { Block } from '../../shared/api.ts';
import { Coins } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import { usageNumber } from './status.ts';

type UsageBlock = Extract<Block, { type: 'usage' }>;

/** Token/cost accounting. Every field is optional, so only what exists is shown. */
export function UsageBlockView({ block }: { block: UsageBlock }) {
  const parts: string[] = [];
  if (block.inputTokens !== undefined) parts.push(`in ${usageNumber(block.inputTokens)}`);
  if (block.outputTokens !== undefined) parts.push(`out ${usageNumber(block.outputTokens)}`);
  if (block.cachedInputTokens !== undefined) parts.push(`cached ${usageNumber(block.cachedInputTokens)}`);
  if (block.contextTokens !== undefined) {
    parts.push(
      block.contextWindow === undefined
        ? `context ${usageNumber(block.contextTokens)}`
        : `context ${usageNumber(block.contextTokens)}/${usageNumber(block.contextWindow)}`,
    );
  }
  if (block.costUsd !== undefined) parts.push(`$${block.costUsd.toFixed(4)}`);
  if (parts.length === 0) return null;
  return (
    <div data-block="usage" className="flex items-center gap-2 text-muted-foreground">
      <Badge variant="secondary" className="gap-1.5 font-mono">
        <Coins size={11} aria-hidden="true" />
        {parts.join(' · ')}
      </Badge>
    </div>
  );
}

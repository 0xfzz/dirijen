import { Coins } from '@phosphor-icons/react';
import type { Block } from '../../shared/api.ts';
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
        ? `ctx ${usageNumber(block.contextTokens)}`
        : `ctx ${usageNumber(block.contextTokens)}/${usageNumber(block.contextWindow)}`,
    );
  }
  if (block.costUsd !== undefined) parts.push(`$${block.costUsd.toFixed(4)}`);
  if (parts.length === 0) return null;
  return (
    <div
      data-block="usage"
      className="flex items-center gap-1.5 font-mono text-ui-2xs text-subtle-foreground"
    >
      <Coins size={12} aria-hidden="true" className="shrink-0" />
      <span>{parts.join(' · ')}</span>
    </div>
  );
}

import type { Block } from '@dirijen/web-sdk';
import { ArrowsClockwise } from '@phosphor-icons/react';

type RetryBlock = Extract<Block, { type: 'retry' }>;

/** The harness is retrying a failed request; `willRetry: false` is the last try. */
export function RetryBlockView({ block }: { block: RetryBlock }) {
  return (
    <div
      data-block="retry"
      className="flex items-start gap-2 rounded-xl border border-warning-border bg-warning-soft px-3 py-2 text-ui-sm"
    >
      <ArrowsClockwise size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="font-medium text-foreground">
          Retry {block.attempt}
          {block.willRetry ? '' : ' · final'}
        </span>
        <span className="text-muted-foreground"> — {block.reason}</span>
      </div>
    </div>
  );
}

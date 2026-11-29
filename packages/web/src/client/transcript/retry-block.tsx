import { ArrowsClockwise, Warning } from '@phosphor-icons/react';
import type { Block } from '../../shared/api.ts';

type RetryBlock = Extract<Block, { type: 'retry' }>;

/** The harness is retrying a failed request; `willRetry: false` is the last try. */
export function RetryBlockView({ block }: { block: RetryBlock }) {
  return (
    <div
      data-block="retry"
      className="flex items-start gap-2 rounded-lg border border-warning/40 bg-status-warning-soft px-3 py-2 text-ui-sm"
    >
      {block.willRetry ? (
        <ArrowsClockwise size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
      ) : (
        <Warning size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
      )}
      <div className="min-w-0">
        <span className="font-medium">
          Retry {block.attempt}
          {block.willRetry ? '' : ' · final'}
        </span>
        <span className="text-muted-foreground"> — {block.reason}</span>
      </div>
    </div>
  );
}

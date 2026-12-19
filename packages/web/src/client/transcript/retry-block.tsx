import type { Block } from '@dirijen/web-sdk';
import { Alert, AlertDescription } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise } from '@phosphor-icons/react';

type RetryBlock = Extract<Block, { type: 'retry' }>;

/** The harness is retrying a failed request; `willRetry: false` is the last try. */
export function RetryBlockView({ block }: { block: RetryBlock }) {
  return (
    <Alert data-block="retry" variant="warning" size="compact">
      <ArrowsClockwise size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      <AlertDescription className="text-ui-sm [overflow-wrap:anywhere]">
        <span className="font-medium text-foreground">
          Retry {block.attempt}
          {block.willRetry ? '' : ' · final'}
        </span>
        <span className="text-muted-foreground"> — {block.reason}</span>
      </AlertDescription>
    </Alert>
  );
}

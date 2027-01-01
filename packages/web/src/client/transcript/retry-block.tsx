import type { Block } from '@dirijen/web-sdk';
import { Alert, AlertDescription, LiveAppear } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise } from '@phosphor-icons/react';

type RetryBlock = Extract<Block, { type: 'retry' }>;

/** The harness is retrying a failed request; `willRetry: false` is the last try. */
export function RetryBlockView({
  block,
  sessionId,
  live = false,
  appearKey,
}: {
  block: RetryBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const resolvedAppearKey =
    appearKey ?? `${sessionId ?? ''}:retry:${block.attempt}:${block.reason.slice(0, 64)}`;
  return (
    <LiveAppear live={live} appearKey={resolvedAppearKey} className="min-w-0">
      <Alert data-block="retry" variant="warning" size="compact">
        <ArrowsClockwise size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <AlertDescription className="text-ui-sm wrap-anywhere">
          <span className="font-medium text-foreground">
            Retry {block.attempt}
            {block.willRetry ? '' : ' · final'}
          </span>
          <span className="text-muted-foreground"> — {block.reason}</span>
        </AlertDescription>
      </Alert>
    </LiveAppear>
  );
}

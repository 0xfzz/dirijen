import type { Block } from '@dirijen/web-sdk';
import { Alert, AlertDescription, LiveAppear } from '@dirijen/web-sdk/ui';
import { Info, Warning } from '@phosphor-icons/react';

type NoticeBlock = Extract<Block, { type: 'notice' }>;

/** Something the user should know that is not an error. */
export function NoticeBlockView({
  block,
  sessionId,
  live = false,
  appearKey,
}: {
  block: NoticeBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const isWarning = block.level === 'warning';
  const resolvedAppearKey =
    appearKey ?? `${sessionId ?? ''}:notice:${block.level}:${block.message.slice(0, 64)}`;
  return (
    <LiveAppear live={live} appearKey={resolvedAppearKey} className="min-w-0">
      <Alert data-block="notice" variant={isWarning ? 'warning' : 'info'}>
        {isWarning ? (
          <Warning size={15} className="shrink-0 text-warning" aria-hidden="true" />
        ) : (
          <Info size={15} className="shrink-0 text-info" aria-hidden="true" />
        )}
        <AlertDescription className="text-ui-sm whitespace-pre-wrap break-words">
          {block.message}
        </AlertDescription>
      </Alert>
    </LiveAppear>
  );
}

import { Info, Warning } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import type { Block } from '../../shared/api.ts';

type NoticeBlock = Extract<Block, { type: 'notice' }>;

/** Something the user should know that is not an error. */
export function NoticeBlockView({ block }: { block: NoticeBlock }) {
  const isWarning = block.level === 'warning';
  return (
    <Alert
      data-block="notice"
      variant={isWarning ? 'warning' : 'default'}
      className={isWarning ? undefined : 'border-info/25 bg-info-soft [&>svg]:text-info'}
    >
      {isWarning ? (
        <Warning size={14} weight="fill" className="shrink-0 text-warning" aria-hidden="true" />
      ) : (
        <Info size={14} weight="fill" className="shrink-0 text-info" aria-hidden="true" />
      )}
      <AlertDescription className="text-ui-sm whitespace-pre-wrap break-words">
        {block.message}
      </AlertDescription>
    </Alert>
  );
}

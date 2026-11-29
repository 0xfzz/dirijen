import { Info, Warning } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import type { Block } from '../../shared/api.ts';

type NoticeBlock = Extract<Block, { type: 'notice' }>;

/** Something the user should know that is not an error. */
export function NoticeBlockView({ block }: { block: NoticeBlock }) {
  return (
    <Alert data-block="notice" variant={block.level === 'warning' ? 'warning' : 'default'}>
      {block.level === 'warning' ? (
        <Warning size={16} aria-hidden="true" />
      ) : (
        <Info size={16} aria-hidden="true" />
      )}
      <AlertDescription className="text-ui-sm whitespace-pre-wrap break-words">
        {block.message}
      </AlertDescription>
    </Alert>
  );
}

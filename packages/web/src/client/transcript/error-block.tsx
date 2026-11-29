import type { Block } from '../../shared/api.ts';
import { Warning } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Badge } from '@/components/ui/badge.tsx';

type ErrorBlock = Extract<Block, { type: 'error' }>;

/** Core's error, with its code and — when it has one — the failure class. */
export function ErrorBlockView({ block }: { block: ErrorBlock }) {
  return (
    <Alert data-block="error" variant="destructive">
      <Warning size={16} aria-hidden="true" />
      <AlertDescription>
        <div className="flex items-center gap-2">
          <span className="text-ui-sm whitespace-pre-wrap break-words">{block.message}</span>
          {block.code === undefined ? null : (
            <Badge variant="destructive-subtle" className="shrink-0 font-mono">
              {block.code}
            </Badge>
          )}
        </div>
        {block.failureClass === undefined ? null : (
          <div className="mt-1 font-mono text-ui-2xs text-muted-foreground">
            {block.failureClass}
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}

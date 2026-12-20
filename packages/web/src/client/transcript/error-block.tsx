import type { Block } from '@dirijen/web-sdk';
import { Alert, AlertDescription, Badge } from '@dirijen/web-sdk/ui';
import { WarningCircle } from '@phosphor-icons/react';

type ErrorBlock = Extract<Block, { type: 'error' }>;

/** Core's error, with its code and — when it has one — the failure class. */
export function ErrorBlockView({ block }: { block: ErrorBlock }) {
  return (
    <Alert data-block="error" variant="destructive">
      <WarningCircle size={15} className="shrink-0 text-destructive" aria-hidden="true" />
      <AlertDescription>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ui-sm font-medium text-foreground whitespace-pre-wrap break-words">
            {block.message}
          </span>
          {block.code === undefined ? null : (
            <Badge
              variant="outline"
              size="sm"
              className="shrink-0 border-destructive-border bg-background text-destructive"
              mono
            >
              {block.code}
            </Badge>
          )}
        </div>
        {block.failureClass === undefined ? null : (
          <div className="mt-1 type-identifier text-muted-foreground">{block.failureClass}</div>
        )}
      </AlertDescription>
    </Alert>
  );
}

import { Card, Collapsible } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { ComponentProps } from 'react';

/** Shared hairline surface for transcript blocks; collapsed rows and cards read as one family. */
export const TRANSCRIPT_BLOCK_CARD_CLASS = 'overflow-hidden rounded-xl border border-border-subtle bg-card';

export function TranscriptBlockCard({ className, ...props }: ComponentProps<typeof Card>) {
  return <Card variant="outlined" padding="none" className={cn('overflow-hidden', className)} {...props} />;
}

export function TranscriptBlockCollapsible({
  card = true,
  failed = false,
  className,
  ...props
}: ComponentProps<typeof Collapsible> & {
  readonly card?: boolean | undefined;
  readonly failed?: boolean | undefined;
}) {
  return (
    <Collapsible
      className={cn(
        'group/root overflow-hidden transition-colors',
        card
          ? cn(TRANSCRIPT_BLOCK_CARD_CLASS, failed ? 'border-destructive-border' : 'border-border-subtle')
          : 'rounded-lg data-[state=open]:border data-[state=open]:border-border-subtle data-[state=open]:bg-card',
        className,
      )}
      {...props}
    />
  );
}

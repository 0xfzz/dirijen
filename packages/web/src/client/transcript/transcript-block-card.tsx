import { Card } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { ComponentProps } from 'react';

/** Shared hairline surface for transcript blocks; collapsed rows and cards read as one family. */
export const TRANSCRIPT_BLOCK_CARD_CLASS = 'overflow-hidden rounded-xl border border-border bg-card';

export function TranscriptBlockCard({ className, ...props }: ComponentProps<typeof Card>) {
  return <Card variant="outlined" padding="none" className={cn('overflow-hidden', className)} {...props} />;
}

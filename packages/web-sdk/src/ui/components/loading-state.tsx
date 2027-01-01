import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '../lib/utils.ts';
import { Spinner } from './ui/spinner.tsx';

const loadingStateVariants = cva('flex items-center justify-center gap-2 text-muted-foreground', {
  variants: {
    size: {
      /** Fills a pane or previewer while its content loads. */
      pane: 'min-h-0 flex-1 p-6 text-ui-sm',
      /** Fills a pane whose frame already supplies the padding. */
      bare: 'min-h-0 flex-1 text-ui-sm',
      /** Sits inside a list or panel body. */
      list: 'px-3 py-6 text-ui-xs',
      'list-roomy': 'py-8 text-ui-xs',
      'list-tall': 'py-10 text-ui-xs',
    },
  },
  defaultVariants: { size: 'pane' },
});

const SPINNER_PX = { pane: 16, bare: 16, list: 14, 'list-roomy': 14, 'list-tall': 14 } as const;

export interface LoadingStateProps extends ComponentProps<'div'>, VariantProps<typeof loadingStateVariants> {
  readonly label: ReactNode;
}

/** Centred spinner with a caption naming what is loading. */
export function LoadingState({ label, size, className, ...props }: LoadingStateProps) {
  return (
    <div data-slot="loading-state" className={cn(loadingStateVariants({ size }), className)} {...props}>
      <Spinner size={SPINNER_PX[size ?? 'pane']} />
      <span>{label}</span>
    </div>
  );
}

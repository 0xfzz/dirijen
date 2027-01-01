import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';

import { cn } from '../lib/utils.ts';

const panelHeaderBarVariants = cva(
  'flex min-h-9 shrink-0 items-center border-b border-border bg-background/95 px-3 py-1.5',
  {
    variants: {
      justify: { start: '', between: 'justify-between', end: 'justify-end' },
      wrap: { true: 'flex-wrap', false: '' },
      gap: { default: 'gap-2', tight: 'gap-1', stacked: 'gap-x-2 gap-y-1', none: '' },
    },
    defaultVariants: { justify: 'start', wrap: false, gap: 'default' },
  },
);

export interface PanelHeaderBarProps
  extends ComponentProps<'div'>,
    VariantProps<typeof panelHeaderBarVariants> {}

/**
 * Action strip at the top of a panel or previewer. `WorkbenchMetaBar` is the
 * quieter caption strip used under a plugin workbench toolbar.
 */
export function PanelHeaderBar({ justify, wrap, gap, className, ...props }: PanelHeaderBarProps) {
  return (
    <div
      data-slot="panel-header-bar"
      className={cn(panelHeaderBarVariants({ justify, wrap, gap }), className)}
      {...props}
    />
  );
}

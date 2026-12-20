import * as React from 'react';

import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '../../lib/utils.ts';

const kbdVariants = cva(
  `inline-flex items-center justify-center rounded border border-border bg-muted/60 text-muted-foreground type-kbd`,
  {
    variants: {
      size: {
        sm: 'h-5 min-w-5 px-1',
        md: 'h-6 min-w-12 px-2 py-1 text-ui-xs text-foreground',
      },
    },
    defaultVariants: { size: 'sm' },
  },
);

function Kbd({
  className,
  size,
  ...props
}: React.ComponentProps<'kbd'> & VariantProps<typeof kbdVariants>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(kbdVariants({ size }), className)}
      {...props}
    />
  );
}

export { Kbd, kbdVariants };

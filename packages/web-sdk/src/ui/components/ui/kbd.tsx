import * as React from 'react';

import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '../../lib/utils.ts';

const kbdVariants = cva(
  // type-kbd fixes one face for every size; keycaps must not change family between sizes.
  `inline-flex items-center justify-center rounded border border-border bg-surface-subtle text-muted-foreground type-kbd`,
  {
    variants: {
      size: {
        // FigCraft "Kbd": 20px cap with 8px horizontal padding.
        sm: 'h-5 min-w-5 px-2',
        md: 'h-6 min-w-12 px-2 py-1',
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

import { type IconProps, SpinnerGap } from '@phosphor-icons/react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '../../lib/utils.ts';

const spinnerVariants = cva('animate-spin', {
  variants: {
    tone: {
      inherit: '',
      muted: 'text-muted-foreground',
      foreground: 'text-foreground',
      warning: 'text-warning',
      info: 'text-info',
    },
  },
  defaultVariants: { tone: 'inherit' },
});

export interface SpinnerProps extends VariantProps<typeof spinnerVariants> {
  /** Pixel size; omitted follows the surrounding icon context. */
  readonly size?: number | undefined;
  readonly weight?: IconProps['weight'];
  /** Accessible name when the spinner stands alone. Without one it is decorative. */
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

/** The one busy indicator for in-progress actions and loads. */
function Spinner({ size, weight, tone, label, className }: SpinnerProps) {
  return (
    <SpinnerGap
      data-slot="spinner"
      {...(size === undefined ? {} : { size })}
      {...(weight === undefined ? {} : { weight })}
      {...(label === undefined ? { 'aria-hidden': true } : { 'aria-label': label })}
      className={cn(spinnerVariants({ tone }), className)}
    />
  );
}

export { Spinner, spinnerVariants };

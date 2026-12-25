import type * as React from 'react';
import { cn } from '../../lib/utils.ts';

/**
 * Minimal SVG canvas primitive for non-icon vector graphics (stage arcs,
 * sparklines, charts). Raw `<svg>` stays inside the UI primitive layer.
 */
export function SvgCanvas({ className, 'aria-hidden': ariaHidden, ...props }: React.ComponentProps<'svg'>) {
  const hasAccessibleName =
    props['aria-label'] !== undefined || props['aria-labelledby'] !== undefined || props.role !== undefined;
  return (
    <svg
      data-slot="svg-canvas"
      aria-hidden={hasAccessibleName ? ariaHidden : (ariaHidden ?? true)}
      className={cn('block', className)}
      {...props}
    />
  );
}

import type * as React from 'react';
import { cn } from '../../lib/utils.ts';

/**
 * Minimal SVG canvas primitive for non-icon vector graphics (stage arcs,
 * sparklines, charts). Raw `<svg>` stays inside the UI primitive layer.
 */
export function SvgCanvas({ className, ...props }: React.ComponentProps<'svg'>) {
  return <svg data-slot="svg-canvas" className={cn('block', className)} {...props} />;
}

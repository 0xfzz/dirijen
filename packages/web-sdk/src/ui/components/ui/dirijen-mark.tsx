import type * as React from 'react';
import { cn } from '../../lib/utils.ts';

export interface DirijenMarkProps extends Omit<React.SVGProps<SVGSVGElement>, 'width' | 'height'> {
  size?: number;
}

/**
 * Dirijen brand tile: a dark rounded square with a blue baton and a white tip.
 * Geometry is the FigCraft `DirijenMark` 18-unit frame (radius 4, baton 1.8 round
 * stroke from bottom-left to top-right, 2.8 tip dot). The tile, baton and tip are
 * fixed brand colours so the mark reads identically in light and dark themes.
 */
function DirijenMark({ size = 22, className, 'aria-label': ariaLabel, ...props }: DirijenMarkProps) {
  const isDecorative =
    ariaLabel === undefined && props['aria-labelledby'] === undefined && props.role === undefined;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 18 18"
      width={size}
      height={size}
      role={isDecorative ? undefined : 'img'}
      aria-label={ariaLabel}
      aria-hidden={isDecorative ? true : props['aria-hidden']}
      data-slot="dirijen-mark"
      className={cn('shrink-0', className)}
      {...props}
    >
      <rect
        x="0.5"
        y="0.5"
        width="17"
        height="17"
        rx="3.5"
        className="fill-mark-tile stroke-mark-edge"
        strokeWidth="1"
      />
      <path
        d="M4.88 12.75 L12.38 5.25"
        className="stroke-mark-baton"
        strokeWidth="1.8"
        strokeLinecap="round"
        fill="none"
      />
      <circle cx="12.8" cy="5.15" r="1.4" className="fill-mark-tip" />
    </svg>
  );
}

export { DirijenMark };

import type * as React from 'react';
import { cn } from '../../lib/utils.ts';

const TIP_PATH =
  'M 331.11 115.72 A 6 6 0 0 1 332.02 106.49 L 367.66 82.73 A 6 6 0 0 1 375.23 83.48 L 428.52 136.77 A 6 6 0 0 1 429.27 144.34 L 405.51 179.98 A 6 6 0 0 1 396.28 180.89 Z';

const STREAM_PATHS = [
  'M 86.00 183.99 L 195.78 183.99 A 66 66 0 0 0 232.39 172.91 L 306.57 123.46 A 6 6 0 0 1 314.14 124.21 L 324.67 134.74 A 6 6 0 0 1 324.54 143.35 L 235.50 227.10 A 18 18 0 0 1 223.16 231.99 L 86.00 231.99 A 6 6 0 0 1 80.00 225.99 L 80.00 189.99 A 6 6 0 0 1 86.00 183.99 Z',
  'M 84.37 402.43 A 6 6 0 0 1 84.51 393.82 L 337.53 155.83 A 6 6 0 0 1 345.89 155.96 L 356.04 166.11 A 6 6 0 0 1 356.17 174.47 L 118.18 427.49 A 6 6 0 0 1 109.57 427.63 Z',
  'M 280.01 426.00 L 280.01 288.84 A 18 18 0 0 1 284.90 276.50 L 368.65 187.46 A 6 6 0 0 1 377.26 187.33 L 387.79 197.86 A 6 6 0 0 1 388.54 205.43 L 339.09 279.61 A 66 66 0 0 0 328.01 316.22 L 328.01 426.00 A 6 6 0 0 1 322.01 432.00 L 286.01 432.00 A 6 6 0 0 1 280.01 426.00 Z',
] as const;

/** Slightly tightened framing so the 3 converging streams fill compact chrome tiles boldly. */
const BADGE_TRANSFORM = 'translate(-13.94 -16.82) scale(1.0600)';

export interface DirijenMarkProps extends Omit<React.SVGProps<SVGSVGElement>, 'width' | 'height'> {
  size?: number;
}

/**
 * Inverted high-contrast Dirijen brand tile for chrome headers.
 *
 * Flips polarity against the active theme (dark tile in light mode, light tile
 * in dark mode) so the mark reads sharply at compact header sizes.
 */
function DirijenMark({ size = 22, className, 'aria-label': ariaLabel, ...props }: DirijenMarkProps) {
  const isDecorative =
    ariaLabel === undefined && props['aria-labelledby'] === undefined && props.role === undefined;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      role={isDecorative ? undefined : 'img'}
      aria-label={ariaLabel}
      aria-hidden={isDecorative ? true : props['aria-hidden']}
      data-slot="dirijen-mark"
      className={cn('shrink-0', className)}
      {...props}
    >
      <rect width="512" height="512" rx="112" className="fill-foreground" />
      <g transform={BADGE_TRANSFORM}>
        <path d={TIP_PATH} className="fill-(--dirijen-baton)" />
        <g className="fill-background">
          {STREAM_PATHS.map((d) => (
            <path key={d.slice(0, 12)} d={d} />
          ))}
        </g>
      </g>
    </svg>
  );
}

export { DirijenMark };

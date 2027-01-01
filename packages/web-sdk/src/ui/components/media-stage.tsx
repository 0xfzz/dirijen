import { Children, type ComponentPropsWithRef, cloneElement, isValidElement, type ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Badge } from './ui/badge.tsx';

export interface MediaStageProps extends Omit<ComponentPropsWithRef<'div'>, 'children'> {
  readonly children: ReactNode;
  /** Persistent instruction hint pinned to the bottom of the stage. */
  readonly hint?: ReactNode | undefined;
  /** Row rendered above the bezel (address bar, toolbar, title). */
  readonly chrome?: ReactNode | undefined;
  /** `browser`: 12px-radius window with the three-dot row. `phone`: device bezel. Omit for the plain stage. */
  readonly frame?: 'browser' | 'phone' | undefined;
}

/**
 * Shared remote-media pedestal: owns all remaining height, centers contained
 * media on a muted canvas, and pins the instruction hint in one place.
 */
const BROWSER_DOTS = [0, 1, 2] as const;
// Reserves room under the media so the hint pill never overlaps the bezel; the
// container variant must repeat because `p-4` at that width would otherwise win.
const HINT_CLEARANCE = 'pb-8 @min-[560px]/workbench:pb-8';

export function MediaStage({ children, hint, chrome, frame, className, ...props }: MediaStageProps) {
  const framed = chrome !== undefined || frame !== undefined;
  const bezel =
    frame === undefined ? (
      children
    ) : (
      <div
        data-slot="media-bezel"
        data-frame={frame}
        className={cn(
          'flex min-h-0 max-h-full max-w-full flex-col overflow-hidden bg-background',
          frame === 'browser'
            ? 'rounded-xl border border-border shadow-elev-2'
            : 'rounded-xl ring-8 ring-foreground/90',
        )}
      >
        {frame === 'browser' ? (
          <div
            aria-hidden="true"
            data-slot="media-browser-dots"
            className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border px-3"
          >
            {BROWSER_DOTS.map((dot) => (
              <span key={dot} className="size-2 rounded-full bg-border" />
            ))}
          </div>
        ) : null}
        {children}
      </div>
    );
  if (framed) {
    return (
      <div
        data-slot="media-stage"
        {...props}
        className={cn(
          'relative flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-hidden bg-muted/20 p-2 @min-[560px]/workbench:p-4',
          hint !== undefined && HINT_CLEARANCE,
          className,
        )}
      >
        {chrome === undefined ? null : (
          <div data-slot="media-stage-chrome" className="flex w-full shrink-0 items-center">
            {chrome}
          </div>
        )}
        {bezel}
        {hint === undefined ? null : (
          <Badge
            variant="secondary"
            size="sm"
            shape="pill"
            className="pointer-events-none absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-1/2 max-w-64 -translate-x-1/2 truncate bg-background/85 px-2.5 py-1 text-muted-foreground shadow-elev-1 type-caption"
          >
            {hint}
          </Badge>
        )}
      </div>
    );
  }
  return (
    <div
      data-slot="media-stage"
      {...props}
      className={cn(
        'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/20 p-2 @min-[560px]/workbench:p-4',
        hint !== undefined && HINT_CLEARANCE,
        className,
      )}
    >
      {children}
      {hint === undefined ? null : (
        <Badge
          variant="secondary"
          size="sm"
          shape="pill"
          className="pointer-events-none absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-1/2 max-w-64 -translate-x-1/2 truncate bg-background/85 px-2.5 py-1 text-muted-foreground shadow-elev-1 type-caption"
        >
          {hint}
        </Badge>
      )}
    </div>
  );
}

export interface MediaFrameProps {
  /** The single media child (`img`, `canvas`, …) that receives the frame chrome. */
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

/**
 * Framed media chrome matching host previewers
 * (`rounded-lg border border-border bg-background shadow-elev-1`).
 *
 * The frame classes attach directly to the media element so `max-h-full` /
 * `max-w-full` constrain it against the stage instead of an auto-height wrapper.
 */
export function MediaFrame({ children, className }: MediaFrameProps) {
  const child = Children.only(children);
  if (!isValidElement<{ className?: string }>(child)) return null;
  const framedClassName = cn(
    'block max-h-full max-w-full rounded-lg border border-border bg-background object-contain shadow-elev-1',
    className,
    child.props.className,
  );
  return cloneElement(child, { className: framedClassName });
}

import { Children, type ComponentPropsWithRef, cloneElement, isValidElement, type ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Badge } from './ui/badge.tsx';

export interface MediaStageProps extends Omit<ComponentPropsWithRef<'div'>, 'children'> {
  readonly children: ReactNode;
  /** Persistent instruction hint pinned to the bottom of the stage. */
  readonly hint?: ReactNode | undefined;
}

/**
 * Shared remote-media pedestal: owns all remaining height, centers contained
 * media on a muted canvas, and pins the instruction hint in one place.
 */
export function MediaStage({ children, hint, className, ...props }: MediaStageProps) {
  return (
    <div
      data-slot="media-stage"
      {...props}
      className={cn(
        'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/20 p-2 @min-[560px]/workbench:p-4',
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

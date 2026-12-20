import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

export interface WorkbenchToolbarProps {
  /** Leading controls that sit beside the primary session control (e.g. history icons). */
  readonly leading?: ReactNode | undefined;
  /** The row's primary session control (address form, device selector + CTA). */
  readonly primary: ReactNode;
  /** Trailing actions; on narrow containers they wrap onto a deliberate second row. */
  readonly actions?: ReactNode | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

/**
 * Container-query toolbar for remote workbenches.
 *
 * Containers at `>= 480px` keep one flat row; below that the session row stays
 * on top with actions wrapping as a right-aligned second row. Layout keys off
 * `@container/workbench` so the same rules hold in a 389px inspector inside a
 * desktop viewport.
 */
export function WorkbenchToolbar({
  leading,
  primary,
  actions,
  ariaLabel = 'Workbench toolbar',
  className,
}: WorkbenchToolbarProps) {
  return (
    <div
      role="toolbar"
      aria-label={ariaLabel}
      data-slot="workbench-toolbar"
      className={cn(
        'flex min-h-9 shrink-0 flex-col gap-1 border-b border-border bg-background/95 px-2 py-1.5 @min-[480px]/workbench:flex-row @min-[480px]/workbench:items-center @min-[480px]/workbench:gap-1.5',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {leading}
        <div className="min-w-0 flex-1">{primary}</div>
      </div>
      {actions === undefined ? null : (
        <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>
      )}
    </div>
  );
}

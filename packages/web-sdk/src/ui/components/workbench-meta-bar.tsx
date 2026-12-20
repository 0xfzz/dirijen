import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

export interface WorkbenchMetaBarProps {
  /** Left region: truncated title/subtitle or status + context. */
  readonly leading: ReactNode;
  /** Right region: dimensions, loading indicator, and other compact metadata. */
  readonly trailing?: ReactNode | undefined;
  readonly className?: string | undefined;
}

/**
 * Compact metadata strip between the toolbar and the stage. Mirrors the host
 * file previewer toolbars (`min-h-9`, hairline border, 12px muted type).
 */
export function WorkbenchMetaBar({ leading, trailing, className }: WorkbenchMetaBarProps) {
  return (
    <div
      data-slot="workbench-meta-bar"
      className={cn(
        `flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-background/95 px-3 py-1 text-muted-foreground type-caption`,
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 truncate">{leading}</div>
      {trailing === undefined ? null : <div className="flex shrink-0 items-center gap-2">{trailing}</div>}
    </div>
  );
}

import type * as React from 'react';

import { cn } from '../lib/utils.ts';

type PaneHeadingLevel = 'h1' | 'h2' | 'h3';
type PaneHeadingSize = 'page' | 'pane' | 'section';

export interface PaneHeadingProps {
  readonly title: string;
  readonly description: string;
  readonly action?: React.ReactNode;
  readonly as?: PaneHeadingLevel;
  readonly size?: PaneHeadingSize;
  readonly className?: string;
}

/** Shared heading rhythm for pages, settings panes, harness tools, plugins, and catalog. */
export function PaneHeading({
  title,
  description,
  action,
  as = 'h3',
  size = 'pane',
  className,
}: PaneHeadingProps) {
  const Heading = as;
  return (
    <div
      data-slot="pane-heading"
      className={cn('flex flex-wrap items-start justify-between gap-2', className)}
    >
      {/* A fixed basis lets long descriptions wrap in place instead of pushing the action to a new row. */}
      <div className="min-w-0 flex-1 basis-60">
        <Heading
          className={cn(
            'text-foreground',
            size === 'page'
              ? 'type-page-title'
              : size === 'section'
                ? 'type-label'
                : 'type-section-title-compact',
          )}
        >
          {title}
        </Heading>
        <p className="text-muted-foreground type-caption">{description}</p>
      </div>
      {action}
    </div>
  );
}

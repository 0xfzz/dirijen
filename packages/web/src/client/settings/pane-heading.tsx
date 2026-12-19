import type { ReactNode } from 'react';

/** Shared heading rhythm for settings panes, harness tools, plugins, and catalog. */
export function PaneHeading({
  title,
  description,
  action,
}: {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div>
        <h3 className="text-ui-md font-semibold text-foreground">{title}</h3>
        <p className="text-ui-xs text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}

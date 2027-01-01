import { PaneHeading, type PaneHeadingProps } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { HTMLAttributes, ReactNode } from 'react';

export interface SettingsPaneTemplateProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
  readonly as?: PaneHeadingProps['as'];
  readonly size?: PaneHeadingProps['size'];
  readonly slot?: string;
  readonly className?: string;
  /** Opt-in bordered card. Default is flush so panes nested in a settings dialog don't box-in-box. */
  readonly framed?: boolean;
  readonly children: ReactNode;
}

/**
 * Pure settings-pane chrome: heading rhythm and neutral spacing around pane content.
 * `framed` adds the bordered pane card (FigCraft `Settings / * Pane`: 10px radius, 20px sides).
 */
export function SettingsPaneTemplate({
  title,
  description,
  action,
  as = 'h3',
  size = 'page',
  slot = 'settings-pane',
  framed = false,
  className,
  children,
  ...props
}: SettingsPaneTemplateProps) {
  return (
    <div
      data-slot={slot}
      className={cn(
        framed ? 'space-y-2 rounded-lg border border-border bg-card px-5 pt-5 pb-4' : 'space-y-4',
        className,
      )}
      {...props}
    >
      <PaneHeading title={title} description={description} action={action} as={as} size={size} />
      {children}
    </div>
  );
}

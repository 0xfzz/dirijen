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
  readonly children: ReactNode;
}

/** Pure settings-pane chrome: heading rhythm plus neutral spacing around pane content. */
export function SettingsPaneTemplate({
  title,
  description,
  action,
  as = 'h3',
  size = 'pane',
  slot = 'settings-pane',
  className,
  children,
  ...props
}: SettingsPaneTemplateProps) {
  return (
    <div data-slot={slot} className={cn('space-y-4', className)} {...props}>
      <PaneHeading title={title} description={description} action={action} as={as} size={size} />
      {children}
    </div>
  );
}

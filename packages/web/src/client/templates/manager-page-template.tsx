import { PaneHeading } from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';

export interface ManagerPageTemplateProps {
  readonly heading: string;
  readonly description: string;
  readonly embedded?: boolean;
  readonly slot?: string;
  readonly actions?: ReactNode;
  readonly banners?: ReactNode;
  readonly installPanel?: ReactNode;
  readonly toolbar?: ReactNode;
  readonly emptyState?: ReactNode;
  readonly children?: ReactNode;
  readonly below?: ReactNode;
}

/**
 * Pure manager-screen chrome shared by the Plugins and Harnesses managers.
 * Domain state and extension slots are supplied by the caller as slots.
 */
export function ManagerPageTemplate({
  heading,
  description,
  embedded = false,
  slot = 'manager-page',
  actions,
  banners,
  installPanel,
  toolbar,
  emptyState,
  children,
  below,
}: ManagerPageTemplateProps) {
  return (
    <div data-slot={slot} className="space-y-4">
      <PaneHeading
        title={heading}
        description={description}
        as={embedded ? 'h3' : 'h2'}
        size={embedded ? 'pane' : 'page'}
        action={actions}
      />
      {banners}
      {installPanel}
      {toolbar}
      {emptyState}
      {children}
      {below}
    </div>
  );
}

/** The one zero state of the Agents tabs, centred in the space the tab has. */

import { defineSurface, EmptyState } from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';

export const AgentsTabEmptyState = defineSurface('agents.empty', AgentsTabEmptyStateView);

function AgentsTabEmptyStateView({
  dataUi,
  icon,
  title,
  hint,
  action,
}: {
  readonly dataUi: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly hint: string;
  readonly action?: ReactNode;
}) {
  return (
    <div data-ui={dataUi} className="flex min-h-64 flex-1 flex-col items-center justify-center p-3">
      <EmptyState size="compact" icon={icon} title={title} hint={hint} action={action} />
    </div>
  );
}

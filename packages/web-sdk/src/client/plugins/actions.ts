/**
 * Declarative action & menu contributions (`sdk.actions.contribute`) rendered
 * by host `<ActionMenuItems>` and `<ActionBar>` components.
 */

import type { ReactNode } from 'react';
import { createExtensionPoint } from '../../shared/extension-registry.ts';
import type { HostStoreSnapshot } from './host-store.ts';
import type { ScopeSnapshot } from './scope-tree.ts';

export interface ActionContributionSpec {
  readonly id?: string | undefined;
  readonly location: string;
  readonly commandId: string;
  readonly label?: string | undefined;
  readonly icon?: ReactNode | ((size?: number) => ReactNode) | undefined;
  readonly args?: unknown | ((scope: ScopeSnapshot, state: HostStoreSnapshot) => unknown);
  readonly group?: string | undefined;
  readonly order?: number | undefined;
  readonly shortcutHint?: string | undefined;
  readonly destructive?: boolean | undefined;
  readonly when?: (scope: ScopeSnapshot, state: HostStoreSnapshot) => boolean;
  readonly disabled?: (scope: ScopeSnapshot, state: HostStoreSnapshot) => boolean;
}

export const actionContributionExtensionPoint = createExtensionPoint<ActionContributionSpec>({
  id: 'ui.action',
  capability: ['ui:contribute', 'ui:slots'],
  dedupeById: true,
  sort: (a, b) => a.order - b.order || a.seq - b.seq,
});

export function registerActionContribution(
  spec: ActionContributionSpec,
  options?: { readonly pluginId?: string; readonly priority?: number; readonly layer?: 'builtin' | 'user' },
): () => void {
  return actionContributionExtensionPoint.contribute({
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    pluginId: options?.pluginId ?? 'plugin',
    layer: options?.layer ?? 'user',
    priority: options?.priority ?? 0,
    order: spec.order ?? 100,
    spec,
  });
}

export function getActionsForLocation(location: string, scope: ScopeSnapshot, state: HostStoreSnapshot) {
  return actionContributionExtensionPoint
    .resolved()
    .filter((entry) => entry.spec.location === location)
    .filter((entry) => {
      if (entry.spec.when === undefined) return true;
      try {
        return entry.spec.when(scope, state);
      } catch {
        return false;
      }
    });
}

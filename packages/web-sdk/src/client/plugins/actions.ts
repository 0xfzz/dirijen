import type { RegisteredContribution } from '../../shared/extension-registry.ts';
import type { ActionContributionSpec } from './actions-core.ts';
import type { HostStoreSnapshot } from './host-store-core.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import type { ScopeSnapshot } from './scope-tree-core.ts';

export * from './actions-core.ts';

export const actionContributionExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.action,
);

export function registerActionContribution(
  spec: ActionContributionSpec,
  options?: { readonly pluginId?: string; readonly priority?: number; readonly layer?: 'builtin' | 'user' },
): () => void {
  return getDefaultClientRuntime().actions.register(spec, options);
}

export function getActionsForLocation(
  location: string,
  scope: ScopeSnapshot,
  state: HostStoreSnapshot,
): readonly RegisteredContribution<ActionContributionSpec>[] {
  return getDefaultClientRuntime().actions.list(location, scope, state);
}

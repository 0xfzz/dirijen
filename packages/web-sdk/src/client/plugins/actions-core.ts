/**
 * Declarative action & menu contributions (`sdk.actions.contribute`) rendered
 * by host `<ActionMenuItems>` and `<ActionBar>` components. Each client runtime
 * owns its action extension point via `runtime.actions` / `runtime.extensions.points.action`.
 */

import type { ReactNode } from 'react';
import type {
  ExtensionPoint,
  ExtensionPointRegistry,
  RegisteredContribution,
} from '../../shared/extension-registry.ts';
import type { HostStoreSnapshot } from './host-store-core.ts';
import type { ScopeSnapshot } from './scope-tree-core.ts';

export interface ActionContributionSpec {
  readonly id?: string | undefined;
  readonly location: string;
  readonly commandId: string;
  readonly label?: string | undefined;
  readonly icon?: ReactNode | ((size?: number) => ReactNode) | undefined;
  /** The command arguments, or a `(scope, state)` function that returns them. */
  readonly args?: unknown;
  readonly group?: string | undefined;
  readonly order?: number | undefined;
  readonly shortcutHint?: string | undefined;
  readonly destructive?: boolean | undefined;
  readonly when?: (scope: ScopeSnapshot, state: HostStoreSnapshot) => boolean;
  readonly disabled?: (scope: ScopeSnapshot, state: HostStoreSnapshot) => boolean;
}

export interface ActionsRuntime {
  readonly point: ExtensionPoint<ActionContributionSpec>;
  register(
    spec: ActionContributionSpec,
    options?: { readonly pluginId?: string; readonly priority?: number; readonly layer?: 'builtin' | 'user' },
  ): () => void;
  list(
    location: string,
    scope: ScopeSnapshot,
    state: HostStoreSnapshot,
  ): readonly RegisteredContribution<ActionContributionSpec>[];
  dispose(): void;
}

export function createActionExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<ActionContributionSpec> {
  return registry.create<ActionContributionSpec>({
    id: 'ui.action',
    capability: ['ui:contribute', 'ui:slots'],
    dedupeById: true,
    sort: (a, b) => a.order - b.order || a.seq - b.seq,
  });
}

export function createActionsRuntime(point: ExtensionPoint<ActionContributionSpec>): ActionsRuntime {
  return {
    point,
    register(spec, options) {
      return point.contribute({
        ...(spec.id !== undefined ? { id: spec.id } : {}),
        pluginId: options?.pluginId ?? 'plugin',
        layer: options?.layer ?? 'user',
        priority: options?.priority ?? 0,
        order: spec.order ?? 100,
        spec,
      });
    },
    list(location, scope, state) {
      return point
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
    },
    dispose() {
      point.dispose();
    },
  };
}

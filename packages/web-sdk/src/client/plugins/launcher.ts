import type { ActionContributionSpec } from './actions.ts';
import type { CommandDefinition, KeybindingRegistration } from './command-bus.ts';
import type { ClientPluginSdk } from './context.ts';
import type { OverlayPageSpec } from './extension-points.ts';
import type { InspectorPanelRegistration } from './inspector-panels.ts';

/** SPA navigation to an overlay page through the host router. */
export function openOverlayPage(path: string): void {
  if (typeof window === 'undefined') return;
  const target = path.startsWith('/') ? path : `/${path}`;
  if (window.location.pathname !== target) {
    window.history.pushState(null, '', target);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
}

export interface LauncherSurfaceSpec {
  readonly page: OverlayPageSpec;
  readonly panel?: Omit<InspectorPanelRegistration, 'pluginId' | 'sdk'> | undefined;
  readonly command: CommandDefinition;
  readonly keybinding?: KeybindingRegistration | undefined;
  readonly action?: ActionContributionSpec | undefined;
}

/**
 * Register a launcher-style plugin surface (overlay page, inspector panel,
 * command, keybinding, and sidebar action) with one deterministic disposer.
 */
export function registerLauncherSurface(sdk: ClientPluginSdk, spec: LauncherSurfaceSpec): () => void {
  const disposers: Array<() => void> = [];
  try {
    disposers.push(sdk.pages.register(spec.page));
    if (spec.panel !== undefined) disposers.push(sdk.ui.panel(spec.panel));
    disposers.push(sdk.commands.register(spec.command));
    if (spec.keybinding !== undefined) disposers.push(sdk.keybindings.register(spec.keybinding));
    if (spec.action !== undefined) disposers.push(sdk.actions.contribute(spec.action));
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose();
    throw error;
  }
  return () => {
    for (const dispose of disposers.splice(0).reverse()) dispose();
  };
}

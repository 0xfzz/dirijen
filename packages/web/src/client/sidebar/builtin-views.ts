import { sidebarViewExtensionPoint } from '@dirijen/web-sdk/client';

export interface SidebarTabSpec {
  readonly id: string;
  readonly dataUi: string;
  readonly label: (counts: { readonly workspaces: number; readonly panes: number }) => string;
}

/** Declarative sidebar navigation tabs registry (also self-hosted on `sidebarViewExtensionPoint`). */
export const SIDEBAR_TABS: readonly SidebarTabSpec[] = [
  {
    id: 'workspaces',
    dataUi: 'sidebar-view-workspaces',
    label: ({ workspaces }) => `Workspaces (${workspaces})`,
  },
  {
    id: 'panes',
    dataUi: 'sidebar-view-panes',
    label: ({ panes }) => `Panes (${panes})`,
  },
];

let builtinSidebarViewsRegistered = false;

/** Registered once during app bootstrap, not as a module side effect of the sidebar view. */
export function ensureBuiltinSidebarViews(): void {
  if (builtinSidebarViewsRegistered) return;
  builtinSidebarViewsRegistered = true;
  sidebarViewExtensionPoint.contribute({
    id: 'workspaces',
    pluginId: 'host',
    layer: 'builtin',
    priority: 0,
    order: 10,
    spec: {
      id: 'workspaces',
      dataUi: 'sidebar-view-workspaces',
      label: ({ workspaces }) => `Workspaces (${workspaces})`,
      render: () => null,
    },
  });
  sidebarViewExtensionPoint.contribute({
    id: 'panes',
    pluginId: 'host',
    layer: 'builtin',
    priority: 0,
    order: 20,
    spec: {
      id: 'panes',
      dataUi: 'sidebar-view-panes',
      label: ({ panes }) => `Panes (${panes})`,
      render: () => null,
    },
  });
}

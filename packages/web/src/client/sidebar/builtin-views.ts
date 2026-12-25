import type { SidebarViewCounts, SidebarViewRenderContext, SidebarViewSpec } from '@dirijen/web-sdk/client';
import { sidebarViewExtensionPoint } from '@dirijen/web-sdk/client';
import type { ReactNode } from 'react';
import type { SessionsSidebarModel } from './use-sessions-sidebar.ts';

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

/**
 * Host render context supplied to every sidebar view contribution. Plugin
 * specs only need the public filter/loading/error fields; built-ins also read
 * the derived model and counts so they follow the same shell/count lifecycle.
 */
export interface SidebarViewHostRenderContext extends SidebarViewRenderContext {
  readonly counts: SidebarViewCounts;
  readonly model: SessionsSidebarModel;
}

export type BuiltinSidebarViewRender = (ctx: SidebarViewHostRenderContext) => ReactNode;

export interface BuiltinSidebarViewRenderer {
  readonly render: BuiltinSidebarViewRender;
  readonly toolbar?: BuiltinSidebarViewRender | undefined;
}

export type BuiltinSidebarViewRenderers = Readonly<Record<string, BuiltinSidebarViewRenderer | undefined>>;

export interface SidebarViewHostSpec extends Omit<SidebarViewSpec, 'render'> {
  readonly render: BuiltinSidebarViewRender;
  readonly toolbar?: BuiltinSidebarViewRender | undefined;
}

export interface BuiltinSidebarViewContribution {
  readonly id: string;
  readonly pluginId: 'host';
  readonly layer: 'builtin';
  readonly priority: number;
  readonly order: number;
  readonly spec: SidebarViewSpec;
}

export function createBuiltinSidebarViewContributions(
  renderers: BuiltinSidebarViewRenderers = {},
): readonly BuiltinSidebarViewContribution[] {
  return SIDEBAR_TABS.map((tab, index) => {
    const renderer = renderers[tab.id];
    const spec: SidebarViewSpec & { readonly toolbar?: BuiltinSidebarViewRender } = {
      id: tab.id,
      dataUi: tab.dataUi,
      label: tab.label,
      render: (ctx) => renderer?.render(ctx as SidebarViewHostRenderContext) ?? null,
      ...(renderer?.toolbar === undefined
        ? {}
        : {
            toolbar: (ctx: SidebarViewHostRenderContext) => renderer.toolbar?.(ctx) ?? null,
          }),
    };
    return {
      id: tab.id,
      pluginId: 'host',
      layer: 'builtin',
      priority: 0,
      order: (index + 1) * 10,
      spec,
    };
  });
}

let builtinSidebarViewsRegistered = false;

/**
 * Registered once during app bootstrap, not as a module side effect of the
 * sidebar view. Renderers are supplied by the composition root so this module
 * stays free of UI/React component imports (and directly modelable).
 */
export function ensureBuiltinSidebarViews(renderers: BuiltinSidebarViewRenderers = {}): void {
  if (builtinSidebarViewsRegistered) return;
  builtinSidebarViewsRegistered = true;
  for (const contribution of createBuiltinSidebarViewContributions(renderers)) {
    sidebarViewExtensionPoint.contribute(contribution);
  }
}

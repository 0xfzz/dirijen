import { PanesView, WorkspacesToolbar, WorkspacesView } from './builtin-view-components.tsx';
import type { BuiltinSidebarViewRenderers, SidebarViewHostRenderContext } from './builtin-views.ts';

/**
 * Eager built-in sidebar renderer map (used by tests and embedders that mount
 * the sidebar outside the lazy app composition root).
 */
export const builtinSidebarViewRenderers: BuiltinSidebarViewRenderers = {
  workspaces: {
    render: ({ model }: SidebarViewHostRenderContext) => <WorkspacesView model={model} />,
    toolbar: ({ model }: SidebarViewHostRenderContext) => <WorkspacesToolbar model={model} />,
  },
  panes: {
    render: ({ model }: SidebarViewHostRenderContext) => <PanesView model={model} />,
  },
};

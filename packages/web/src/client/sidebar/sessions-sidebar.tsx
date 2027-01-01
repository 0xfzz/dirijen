import { AttentionInboxSection } from '../attention/inbox/inbox-section.tsx';
import { SidebarActionsProvider } from './sidebar-context.tsx';
import { SidebarFooterMenu } from './sidebar-footer-menu.tsx';
import { SidebarHeader } from './sidebar-header.tsx';
import { SidebarRowFocusProvider } from './sidebar-row-focus.tsx';
import { SidebarViewBody } from './sidebar-view-body.tsx';
import { type SessionsSidebarProps, useSessionsSidebarModel } from './use-sessions-sidebar.ts';

export { SIDEBAR_TABS, type SidebarTabSpec } from './builtin-views.ts';
export type { SidebarActions } from './sidebar-context.tsx';

/**
 * The sessions sidebar: a clean 2-level list grouped by Workspace with optional
 * workspace focus filtering, inline folder/worktree filter pills, and crisp
 * branch context badges per conversation.
 */
export function SessionsSidebar(props: SessionsSidebarProps) {
  const model = useSessionsSidebarModel(props);

  return (
    <SidebarRowFocusProvider>
      <SidebarActionsProvider value={model.sidebarScopeValue}>
        <aside
          aria-label="Conversations"
          data-ui="sessions-sidebar"
          className="@container/sidebar flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground"
        >
          <SidebarHeader
            onOpenSettings={model.onOpenSettings}
            onOpenPolicy={model.onOpenPolicy}
            onOpenPlugins={model.onOpenPlugins}
            onOpenGallery={model.onOpenGallery}
            onLogout={model.onLogout}
            onCreate={model.onCreate}
            onCreatePane={model.onCreatePane}
            onCreateWorkspace={model.onCreateWorkspace}
            onRefresh={model.onRefresh}
            onNavigated={model.onNavigated}
            onCollapseSidebar={model.onCollapseSidebar}
            onOpenPalette={model.onOpenPalette}
          />
          <SidebarViewBody model={model} lead={<AttentionInboxSection onNavigated={model.onNavigated} />} />
          <SidebarFooterMenu
            onOpenSettings={model.onOpenSettings}
            onOpenPolicy={model.onOpenPolicy}
            onOpenPlugins={model.onOpenPlugins}
            onOpenGallery={model.onOpenGallery}
            onLogout={model.onLogout}
            onNavigated={model.onNavigated}
          />
        </aside>
      </SidebarActionsProvider>
    </SidebarRowFocusProvider>
  );
}

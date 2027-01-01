import { APP_NAME } from '@dirijen/web-sdk';
import { useMediaQuery } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  ActionMenuItems,
  DirijenMark,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  IconButton,
} from '@dirijen/web-sdk/ui';
import {
  ArrowsClockwise,
  Columns,
  DotsThree,
  FolderPlus,
  GearSix,
  ListMagnifyingGlass,
  NotePencil,
  Plus,
  SidebarSimple,
  X,
} from '@phosphor-icons/react';
import { DEFAULT_SETTINGS_SECTION_ID } from '../lib/settings-sections.ts';
import type { SidebarActions } from './sidebar-context.tsx';
import { SHORT_SIDEBAR_QUERY, SidebarFooterMenuItems } from './sidebar-footer-menu.tsx';

export type SidebarHeaderProps = Pick<
  SidebarActions,
  | 'onCreate'
  | 'onCreatePane'
  | 'onCreateWorkspace'
  | 'onRefresh'
  | 'onNavigated'
  | 'onCollapseSidebar'
  | 'onOpenPalette'
  | 'onOpenSettings'
  | 'onOpenPolicy'
  | 'onOpenPlugins'
  | 'onOpenGallery'
  | 'onLogout'
>;

export const SidebarHeader = defineSurface('sidebar.header', SidebarHeaderView);

/**
 * FigCraft 01.2 `BrandHdr`: h-11, pl-3 pr-2, brand mark + title on left, NotePencil + SidebarSimple on right.
 * Desktop pairs New chat with creation/refresh overflow and a real sidebar
 * collapse control. Compact drawers expose the same actions plus palette and close.
 */
function SidebarHeaderView({
  onCreate,
  onCreatePane,
  onCreateWorkspace,
  onRefresh,
  onNavigated,
  onCollapseSidebar,
  onOpenPalette,
  onOpenSettings,
  onOpenPolicy,
  onOpenPlugins,
  onOpenGallery,
  onLogout,
}: SidebarHeaderProps) {
  const short = useMediaQuery(SHORT_SIDEBAR_QUERY);
  return (
    <div
      data-slot="sidebar-header"
      data-sheet-drag-handle=""
      className="flex h-11 shrink-0 items-center justify-between pr-2 pl-5 select-none touch-or-compact:h-12 max-compact:h-13 max-compact:pr-4 max-compact:pl-6"
    >
      <span className="inline-flex min-w-0 items-center gap-2 text-ui-md font-semibold text-foreground">
        <DirijenMark size={18} />
        {/* Compact drawer is the Chats list (15.3); the desktop panel keeps the product name. */}
        <span className="truncate max-compact:hidden">{APP_NAME}</span>
        <span className="hidden truncate max-compact:inline">Chats</span>
      </span>
      <div className="flex shrink-0 items-center gap-1">
        {onCreate === undefined ? null : (
          <IconButton
            label="New chat"
            size="icon-sm"
            onClick={onCreate}
            className="size-7 text-muted-foreground hover:text-foreground touch-or-compact:size-11"
          >
            <NotePencil size={15} aria-hidden="true" className="max-compact:hidden" />
            <Plus size={20} aria-hidden="true" className="hidden max-compact:block" />
          </IconButton>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              label="Create and refresh"
              size="icon-sm"
              data-ui="sidebar-new-menu"
              className="size-7 text-muted-foreground hover:text-foreground touch-or-compact:size-11"
            >
              <DotsThree size={20} aria-hidden="true" />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {onOpenPalette === undefined ? null : (
              <DropdownMenuItem className="hidden max-compact:flex" onSelect={onOpenPalette}>
                <ListMagnifyingGlass
                  size={14}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span>Commands…</span>
              </DropdownMenuItem>
            )}
            {onCreatePane === undefined ? null : (
              <DropdownMenuItem data-ui="sidebar-new-pane" onSelect={() => onCreatePane()}>
                <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>New pane…</span>
              </DropdownMenuItem>
            )}
            {onCreateWorkspace === undefined ? null : (
              <DropdownMenuItem data-ui="sidebar-new-workspace" onSelect={onCreateWorkspace}>
                <FolderPlus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>New workspace…</span>
              </DropdownMenuItem>
            )}
            {onCreatePane !== undefined || onCreateWorkspace !== undefined ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem data-ui="sidebar-refresh" onSelect={onRefresh}>
              <ArrowsClockwise size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>Refresh list</span>
            </DropdownMenuItem>
            {short ? (
              <>
                <DropdownMenuSeparator />
                {onOpenSettings === undefined ? null : (
                  <DropdownMenuItem
                    onSelect={() => {
                      onNavigated?.();
                      onOpenSettings(DEFAULT_SETTINGS_SECTION_ID);
                    }}
                  >
                    <GearSix size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span>Settings</span>
                  </DropdownMenuItem>
                )}
                <SidebarFooterMenuItems
                  onOpenPolicy={onOpenPolicy}
                  onOpenPlugins={onOpenPlugins}
                  onOpenGallery={onOpenGallery}
                  onLogout={onLogout}
                  onNavigated={onNavigated}
                  location="sidebar.actions.menu"
                />
              </>
            ) : (
              <ActionMenuItems location="sidebar.actions.menu" scope={{ surface: 'sidebar' }} />
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {onCollapseSidebar === undefined ? null : (
          <IconButton
            label="Collapse sidebar"
            size="icon-sm"
            onClick={onCollapseSidebar}
            className="size-7 text-muted-foreground hover:text-foreground max-compact:hidden"
          >
            <SidebarSimple size={15} aria-hidden="true" />
          </IconButton>
        )}
        {onNavigated === undefined ? null : (
          <IconButton
            label="Close conversations"
            size="icon-sm"
            onClick={onNavigated}
            className="size-7 text-muted-foreground hover:text-foreground touch-or-compact:size-11"
          >
            <X size={15} aria-hidden="true" />
          </IconButton>
        )}
      </div>
    </div>
  );
}

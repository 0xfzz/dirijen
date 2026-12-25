import { APP_NAME } from '@dirijen/web-sdk';
import {
  ActionMenuItems,
  Button,
  DirijenMark,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, Columns, DotsThree, FolderPlus, Plus, X } from '@phosphor-icons/react';
import type { SidebarActions } from './sidebar-context.tsx';

export type SidebarHeaderProps = Pick<
  SidebarActions,
  'onCreate' | 'onCreatePane' | 'onCreateWorkspace' | 'onRefresh' | 'onNavigated'
>;

/** Sidebar top chrome: brand, new-chat action, and workspace/pane menu. */
export function SidebarHeader({
  onCreate,
  onCreatePane,
  onCreateWorkspace,
  onRefresh,
  onNavigated,
}: SidebarHeaderProps) {
  return (
    <div
      data-slot="sidebar-header"
      data-sheet-drag-handle=""
      className="flex h-10 shrink-0 items-center gap-1 border-b border-sidebar-border px-2.5 select-none touch-or-compact:h-11 @[200px]/sidebar:px-3"
    >
      <span className="inline-flex min-w-0 flex-1 items-center gap-2 type-section-title-compact">
        <DirijenMark size={22} />
        <span className="truncate">{APP_NAME}</span>
      </span>
      {onCreate === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label="New conversation"
          onClick={onCreate}
          className="h-7 gap-1 rounded-md px-1.5 font-medium text-muted-foreground hover:text-foreground touch-or-compact:h-9 @[210px]/sidebar:px-2"
        >
          <Plus size={14} aria-hidden="true" />
          <span className="hidden @[210px]/sidebar:inline">New chat</span>
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            label="Workspace and pane actions"
            size="icon-sm"
            data-ui="sidebar-new-menu"
            className="text-muted-foreground hover:text-foreground touch-or-compact:size-9"
          >
            <DotsThree size={15} aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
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
          <ActionMenuItems location="sidebar.actions.menu" scope={{ surface: 'sidebar' }} />
        </DropdownMenuContent>
      </DropdownMenu>
      {onNavigated === undefined ? null : (
        <IconButton
          label="Close conversations"
          size="icon-sm"
          onClick={onNavigated}
          className="text-muted-foreground hover:text-foreground touch-or-compact:size-9"
        >
          <X size={14} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}

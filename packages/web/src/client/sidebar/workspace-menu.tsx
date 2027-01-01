import type { Workspace } from '@dirijen/web-sdk';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import { DotsThree, GitBranch, PencilSimple, Plus } from '@phosphor-icons/react';
export interface WorkspaceMenuProps {
  readonly workspace: Workspace;
  readonly newChatCwd: string | null;
  readonly onNewChat?: (() => void) | undefined;
  readonly onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
  readonly onEditWorkspace?: ((workspace: Workspace) => void) | undefined;
}

const ICON_CLASS = 'shrink-0 text-foreground';

export const WorkspaceMenu = defineSurface('sidebar.workspaceMenu', WorkspaceMenuView);

/** Folder menu (FigCraft 06.7): new chat and workspace actions. Send targets live in the composer. */
function WorkspaceMenuView({
  workspace,
  newChatCwd,
  onNewChat,
  onCreateWorktree,
  onEditWorkspace,
}: WorkspaceMenuProps) {
  const worktreeAvailable = onCreateWorktree !== undefined && newChatCwd !== null && newChatCwd !== '';

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          responsiveTouch
          aria-label={`Workspace menu for ${workspace.name}`}
          className="shrink-0 text-muted-foreground opacity-45 transition-opacity group-hover/ws-header:opacity-100 group-focus-within/ws-header:opacity-100 hover:bg-sidebar-accent hover:text-foreground"
        >
          <DotsThree size={14} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-65" padding="roomy">
        {onNewChat !== undefined ? (
          <DropdownMenuItem weight="medium" onSelect={() => onNewChat()}>
            <Plus size={16} className={ICON_CLASS} aria-hidden="true" />
            <span className="min-w-0 truncate">{`New chat in ${workspace.name}`}</span>
          </DropdownMenuItem>
        ) : null}

        {worktreeAvailable ? (
          <DropdownMenuItem weight="medium" onSelect={() => onCreateWorktree(workspace)}>
            <GitBranch size={16} className={ICON_CLASS} aria-hidden="true" />
            <span className="min-w-0 truncate">New branch worktree…</span>
          </DropdownMenuItem>
        ) : null}

        {onEditWorkspace !== undefined ? (
          <DropdownMenuItem weight="medium" onSelect={() => onEditWorkspace(workspace)}>
            <PencilSimple size={16} className={ICON_CLASS} aria-hidden="true" />
            <span className="min-w-0 truncate">Edit workspace…</span>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

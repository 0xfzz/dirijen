import type { FsDirsResponse, Workspace } from '@dirijen/web-sdk';
import {
  Button,
  FolderBrowser,
  IconButton,
  Input,
  Label,
  OptionListItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@dirijen/web-sdk/ui';
import { folderName, shortPath } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowLeft,
  CaretDown,
  FolderOpen,
  FolderPlus,
  FolderSimple,
  GitBranch,
  Stack,
  X,
} from '@phosphor-icons/react';
import { type RefObject, useState } from 'react';

export interface WorkspaceTargetController {
  readonly list: readonly Workspace[];
  readonly selectedId: string;
  readonly selected: Workspace | undefined;
  readonly creating: boolean;
  readonly newName: string;
  readonly error: string | null;
  readonly popoverOpen: boolean;
  readonly nameInputRef?: RefObject<HTMLInputElement | null> | undefined;
  readonly onPopoverOpenChange: (open: boolean) => void;
  readonly onChoose: (nextId: string) => void;
  readonly onToggleCreate: (creating: boolean) => void;
  readonly onNewNameChange: (name: string) => void;
  readonly onBlur: () => void;
  readonly onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
}

export interface FolderTargetController {
  readonly choices: readonly string[];
  readonly cwd: string;
  readonly serverCwd: string;
  readonly error: string | null;
  readonly popoverOpen: boolean;
  readonly browserOpen: boolean;
  readonly cwdInputRef?: RefObject<HTMLInputElement | null> | undefined;
  readonly loadDirs: (path?: string) => Promise<FsDirsResponse>;
  readonly createDir: (parent: string, name: string) => Promise<FsDirsResponse>;
  readonly onPopoverOpenChange: (open: boolean) => void;
  readonly onBrowserOpenChange: (open: boolean) => void;
  readonly onCwdChange: (nextCwd: string) => void;
  readonly onBlur: () => void;
}

export interface TargetSelectorsProps {
  readonly workspace: WorkspaceTargetController;
  readonly folder: FolderTargetController;
  /** Branch of a recent session in the selected folder, when one is known. */
  readonly branch?: string | null | undefined;
}

function FolderPickerBody({
  folder,
  closeOnSelect,
  onClose,
  showNewWorktree,
  onNewWorktree,
}: {
  readonly folder: FolderTargetController;
  readonly closeOnSelect: boolean;
  readonly onClose: () => void;
  readonly showNewWorktree: boolean;
  readonly onNewWorktree: () => void;
}) {
  const trimmedCwd = folder.cwd.trim();
  if (folder.browserOpen) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => folder.onBrowserOpenChange(false)}
            className="-ml-1 gap-1 px-1.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft size={12} aria-hidden="true" />
            <span>Back</span>
          </Button>
          <span className="text-ui-xs font-medium text-muted-foreground">Browse folders</span>
        </div>
        <FolderBrowser
          loadDirs={folder.loadDirs}
          createDir={folder.createDir}
          initialPath={trimmedCwd || folder.serverCwd}
          selectedPaths={trimmedCwd ? [trimmedCwd] : []}
          selectCurrentLabel="Use folder"
          onSelect={(picked) => {
            folder.onCwdChange(picked);
            folder.onBrowserOpenChange(false);
            if (closeOnSelect) onClose();
          }}
        />
      </div>
    );
  }
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="new-session-cwd" className="text-ui-xs font-medium text-foreground">
          Working folder
        </Label>
        <Input
          ref={folder.cwdInputRef}
          id="new-session-cwd"
          value={folder.cwd}
          required
          aria-required="true"
          aria-invalid={folder.error !== null ? true : undefined}
          aria-describedby={folder.error !== null ? 'new-session-cwd-error' : undefined}
          onChange={(event) => folder.onCwdChange(event.target.value)}
          onBlur={folder.onBlur}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && trimmedCwd !== '') {
              event.preventDefault();
              onClose();
            }
          }}
          placeholder={folder.serverCwd || '/path/to/project'}
          spellCheck={false}
          autoComplete="off"
          className="h-8 font-mono text-ui-xs touch-or-compact:text-ui-xl"
        />
        {folder.error === null ? null : (
          <p id="new-session-cwd-error" role="alert" className="text-ui-xs text-destructive">
            {folder.error}
          </p>
        )}
      </div>

      {folder.choices.length > 0 ? (
        <div className="space-y-1">
          <div className="text-ui-xs font-medium text-muted-foreground">Recent folders</div>
          <div className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
            {folder.choices.map((path) => (
              <OptionListItem
                key={path}
                label={folderName(path)}
                description={shortPath(path, 3)}
                descriptionMono
                selected={trimmedCwd === path}
                onClick={() => {
                  folder.onCwdChange(path);
                  if (closeOnSelect) onClose();
                }}
              />
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => folder.onBrowserOpenChange(true)}
          className="gap-1.5"
        >
          <FolderOpen size={13} aria-hidden="true" />
          <span>Browse…</span>
        </Button>
        {showNewWorktree ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              onClose();
              onNewWorktree();
            }}
            className="gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <GitBranch size={13} aria-hidden="true" />
            <span>New worktree…</span>
          </Button>
        ) : null}
      </div>
    </>
  );
}

function WorkspacePickerBody({
  workspace,
  showNewWorkspaceInput,
  onClose,
}: {
  readonly workspace: WorkspaceTargetController;
  readonly showNewWorkspaceInput: boolean;
  readonly onClose: () => void;
}) {
  if (showNewWorkspaceInput) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="new-session-workspace-name" className="text-ui-xs font-medium text-foreground">
            New workspace
          </Label>
          {workspace.list.length > 0 ? (
            <IconButton
              label="Choose existing workspace"
              variant="ghost"
              size="icon-sm"
              onClick={() => workspace.onToggleCreate(false)}
              className="size-6"
            >
              <X size={12} aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>
        <Input
          ref={workspace.nameInputRef}
          id="new-session-workspace-name"
          value={workspace.newName}
          required
          aria-required="true"
          aria-invalid={workspace.error !== null ? true : undefined}
          aria-describedby={workspace.error !== null ? 'new-session-workspace-error' : undefined}
          onChange={(event) => workspace.onNewNameChange(event.target.value)}
          onBlur={workspace.onBlur}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && workspace.newName.trim() !== '') {
              event.preventDefault();
              onClose();
            }
          }}
          placeholder="e.g. Work, Personal, Research"
          autoComplete="off"
          className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
        />
        {workspace.error === null ? null : (
          <p id="new-session-workspace-error" role="alert" className="text-ui-xs text-destructive">
            {workspace.error}
          </p>
        )}
        <div className="flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={workspace.newName.trim() === ''}
            onClick={onClose}
          >
            Done
          </Button>
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="text-ui-xs font-medium text-foreground">Workspace</div>
      <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
        {workspace.list.map((ws) => (
          <OptionListItem
            key={ws.id}
            label={ws.name}
            selected={ws.id === workspace.selectedId}
            onClick={() => {
              workspace.onChoose(ws.id);
              onClose();
            }}
          />
        ))}
      </div>
      <div className="border-t border-border/60 pt-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => workspace.onToggleCreate(true)}
          className="w-full justify-start gap-1.5 text-muted-foreground hover:text-foreground"
        >
          <FolderPlus size={13} aria-hidden="true" />
          <span>New workspace…</span>
        </Button>
      </div>
    </>
  );
}

/**
 * Compact top bar above the onboarding/new-session composer for switching
 * the active working folder and workspace via clean inline popovers. Below
 * the compact container breakpoint the two pills collapse into one combined
 * context trigger whose popover edits folder, branch visibility, and workspace.
 */
export function TargetSelectors({ workspace, folder, branch }: TargetSelectorsProps) {
  const [combinedOpen, setCombinedOpen] = useState(false);
  const trimmedCwd = folder.cwd.trim();
  const folderLabel = trimmedCwd === '' ? 'Select folder' : folderName(trimmedCwd);
  const showNewWorkspaceInput = workspace.list.length === 0 || workspace.creating;
  const workspaceLabel = showNewWorkspaceInput
    ? workspace.newName.trim() || 'New workspace'
    : (workspace.selected?.name ?? 'Select workspace');
  const showNewWorktree =
    workspace.onCreateWorktree !== undefined && workspace.selected !== undefined && trimmedCwd !== '';
  const triggerNewWorktree = (): void => {
    if (workspace.selected !== undefined) workspace.onCreateWorktree?.(workspace.selected);
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <Popover
        open={combinedOpen}
        onOpenChange={(open) => {
          setCombinedOpen(open);
          if (!open) folder.onBrowserOpenChange(false);
        }}
      >
        <PopoverTrigger
          data-ui="new-session-context-trigger"
          variant="ghost"
          size="xs"
          aria-label={`Working folder and workspace: ${folderLabel}, ${workspaceLabel}`}
          title={
            trimmedCwd === ''
              ? 'Choose working folder and workspace'
              : `${trimmedCwd} · ${workspaceLabel}${branch ? ` · ⑂ ${branch}` : ''}`
          }
          className={cn(
            'inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-9 hover:text-foreground @[480px]/thread:hidden',
            folder.error !== null || workspace.error !== null ? 'text-destructive' : '',
          )}
        >
          <FolderSimple size={14} className="shrink-0 opacity-80" aria-hidden="true" />
          <span className="min-w-0 truncate text-foreground">{folderLabel}</span>
          <span aria-hidden="true" className="shrink-0 text-subtle-foreground">
            ·
          </span>
          <span className="min-w-0 truncate">{workspaceLabel}</span>
          <CaretDown size={11} className="shrink-0 opacity-65" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverContent
          side="bottom"
          align="start"
          className="max-h-[min(32rem,var(--popover-max-h,calc(var(--app-viewport-height,100dvh)-16px)))] w-[min(25rem,calc(100vw-24px))] space-y-3 overflow-y-auto overscroll-contain p-3 @[480px]/thread:hidden"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-xs font-semibold text-foreground">Workspace &amp; folder</span>
            {branch ? (
              <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
                <GitBranch size={11} className="shrink-0" aria-hidden="true" />
                <span className="truncate font-mono text-ui-2xs">{branch}</span>
              </span>
            ) : null}
          </div>
          <div className="space-y-2.5">
            <FolderPickerBody
              folder={folder}
              closeOnSelect={false}
              onClose={() => setCombinedOpen(false)}
              showNewWorktree={showNewWorktree}
              onNewWorktree={triggerNewWorktree}
            />
          </div>
          <div className="space-y-2.5 border-t border-border/60 pt-2.5">
            <WorkspacePickerBody
              workspace={workspace}
              showNewWorkspaceInput={showNewWorkspaceInput}
              onClose={() => setCombinedOpen(false)}
            />
          </div>
        </PopoverContent>
      </Popover>

      <Popover
        open={folder.popoverOpen}
        onOpenChange={(open) => {
          folder.onPopoverOpenChange(open);
          if (!open) folder.onBrowserOpenChange(false);
        }}
      >
        <PopoverTrigger
          id="new-session-folder-trigger"
          variant="ghost"
          size="xs"
          aria-label={`Working folder: ${folderLabel}`}
          title={
            trimmedCwd === '' ? 'Choose working folder' : branch ? `${trimmedCwd} · ⑂ ${branch}` : trimmedCwd
          }
          className={cn(
            'hidden h-7 max-w-44 gap-1.5 rounded-md px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-9 hover:text-foreground @[420px]/thread:max-w-56 @[480px]/thread:inline-flex',
            folder.error !== null ? 'text-destructive' : '',
          )}
        >
          <FolderSimple size={14} className="shrink-0 opacity-80" aria-hidden="true" />
          <span className="min-w-0 truncate">{folderLabel}</span>
          {branch ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground/75">
              <GitBranch size={11} className="shrink-0" aria-hidden="true" />
              <span className="max-w-24 truncate font-mono text-ui-2xs">{branch}</span>
            </span>
          ) : null}
          <CaretDown size={11} className="shrink-0 opacity-65" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverContent
          side="bottom"
          align="start"
          className="max-h-[min(28rem,var(--popover-max-h,calc(var(--app-viewport-height,100dvh)-16px)))] w-[min(30rem,calc(100vw-24px))] space-y-2.5 overflow-y-auto overscroll-contain p-3"
        >
          <FolderPickerBody
            folder={folder}
            closeOnSelect
            onClose={() => folder.onPopoverOpenChange(false)}
            showNewWorktree={showNewWorktree}
            onNewWorktree={triggerNewWorktree}
          />
        </PopoverContent>
      </Popover>

      <Popover open={workspace.popoverOpen} onOpenChange={workspace.onPopoverOpenChange}>
        <PopoverTrigger
          id="new-session-workspace-trigger"
          variant="ghost"
          size="xs"
          aria-label={`Workspace: ${workspaceLabel}`}
          className={cn(
            'hidden h-7 max-w-32 gap-1.5 rounded-md px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-9 hover:text-foreground @[420px]/thread:max-w-48 @[480px]/thread:inline-flex',
            workspace.error !== null ? 'text-destructive' : '',
          )}
        >
          <Stack size={14} className="shrink-0 opacity-80" aria-hidden="true" />
          <span className="min-w-0 truncate">{workspaceLabel}</span>
          <CaretDown size={11} className="shrink-0 opacity-65" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverContent
          side="bottom"
          align="start"
          className="max-h-[min(28rem,var(--popover-max-h,calc(var(--app-viewport-height,100dvh)-16px)))] w-[min(19rem,calc(100vw-24px))] space-y-2.5 overflow-y-auto overscroll-contain p-3"
        >
          <WorkspacePickerBody
            workspace={workspace}
            showNewWorkspaceInput={showNewWorkspaceInput}
            onClose={() => workspace.onPopoverOpenChange(false)}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

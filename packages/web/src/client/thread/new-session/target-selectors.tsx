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
  X,
} from '@phosphor-icons/react';
import type { RefObject } from 'react';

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

/**
 * Compact top bar above the onboarding/new-session composer for switching
 * the active working folder and workspace via clean inline popovers.
 */
export function TargetSelectors({ workspace, folder, branch }: TargetSelectorsProps) {
  const trimmedCwd = folder.cwd.trim();
  const folderLabel = trimmedCwd === '' ? 'Select folder' : folderName(trimmedCwd);
  const showNewWorkspaceInput = workspace.list.length === 0 || workspace.creating;
  const workspaceLabel = showNewWorkspaceInput
    ? workspace.newName.trim() || 'New workspace'
    : (workspace.selected?.name ?? 'Select workspace');

  return (
    <div className="flex flex-wrap items-center gap-1">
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
            'h-7 max-w-56 gap-1.5 rounded-md px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-9 hover:text-foreground',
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
          className="w-[min(30rem,calc(100vw-24px))] space-y-2.5 p-3"
        >
          {folder.browserOpen ? (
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
                  folder.onPopoverOpenChange(false);
                }}
              />
            </div>
          ) : (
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
                    if (event.key === 'Enter' && folder.cwd.trim() !== '') {
                      event.preventDefault();
                      folder.onPopoverOpenChange(false);
                    }
                  }}
                  placeholder={folder.serverCwd || '/path/to/project'}
                  spellCheck={false}
                  autoComplete="off"
                  className="h-8 font-mono text-ui-xs touch-or-compact:text-base"
                />
                {folder.error === null ? null : (
                  <p id="new-session-cwd-error" role="alert" className="text-ui-2xs text-destructive">
                    {folder.error}
                  </p>
                )}
              </div>

              {folder.choices.length > 0 ? (
                <div className="space-y-1">
                  <div className="text-ui-2xs font-medium text-muted-foreground">Recent folders</div>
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
                          folder.onPopoverOpenChange(false);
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
                {workspace.onCreateWorktree !== undefined && workspace.selected && trimmedCwd !== '' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      folder.onPopoverOpenChange(false);
                      if (workspace.selected) workspace.onCreateWorktree?.(workspace.selected);
                    }}
                    className="gap-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <GitBranch size={13} aria-hidden="true" />
                    <span>New worktree…</span>
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>

      <Popover open={workspace.popoverOpen} onOpenChange={workspace.onPopoverOpenChange}>
        <PopoverTrigger
          id="new-session-workspace-trigger"
          variant="ghost"
          size="xs"
          aria-label={`Workspace: ${workspaceLabel}`}
          className={cn(
            'h-7 max-w-48 gap-1.5 rounded-md px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-9 hover:text-foreground',
            workspace.error !== null ? 'text-destructive' : '',
          )}
        >
          <FolderSimple size={14} className="shrink-0 opacity-80" aria-hidden="true" />
          <span className="min-w-0 truncate">{workspaceLabel}</span>
          <CaretDown size={11} className="shrink-0 opacity-65" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverContent
          side="bottom"
          align="start"
          className="w-[min(19rem,calc(100vw-24px))] space-y-2.5 p-3"
        >
          {showNewWorkspaceInput ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label
                  htmlFor="new-session-workspace-name"
                  className="text-ui-xs font-medium text-foreground"
                >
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
                    workspace.onPopoverOpenChange(false);
                  }
                }}
                placeholder="e.g. Work, Personal, Research"
                autoComplete="off"
                className="h-8 text-ui-xs touch-or-compact:text-base"
              />
              {workspace.error === null ? null : (
                <p id="new-session-workspace-error" role="alert" className="text-ui-2xs text-destructive">
                  {workspace.error}
                </p>
              )}
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={workspace.newName.trim() === ''}
                  onClick={() => workspace.onPopoverOpenChange(false)}
                >
                  Done
                </Button>
              </div>
            </div>
          ) : (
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
                      workspace.onPopoverOpenChange(false);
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
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

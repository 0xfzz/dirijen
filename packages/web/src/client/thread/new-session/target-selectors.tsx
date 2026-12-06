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
  Laptop,
  X,
} from '@phosphor-icons/react';

export interface TargetSelectorsProps {
  readonly workspaces: readonly Workspace[];
  readonly selectedWorkspaceId: string;
  readonly selectedWorkspace: Workspace | undefined;
  readonly creatingWorkspace: boolean;
  readonly newWorkspaceName: string;
  readonly workspaceError: string | null;
  readonly folderChoices: readonly string[];
  readonly cwd: string;
  readonly folderError: string | null;
  readonly serverCwd: string;
  readonly folderPopoverOpen: boolean;
  readonly workspacePopoverOpen: boolean;
  readonly browserOpen: boolean;
  readonly loadDirs: (path?: string) => Promise<FsDirsResponse>;
  readonly createDir: (parent: string, name: string) => Promise<FsDirsResponse>;
  readonly onFolderPopoverOpenChange: (open: boolean) => void;
  readonly onWorkspacePopoverOpenChange: (open: boolean) => void;
  readonly onBrowserOpenChange: (open: boolean) => void;
  readonly onChooseWorkspace: (nextId: string) => void;
  readonly onToggleCreateWorkspace: (creating: boolean) => void;
  readonly onNewWorkspaceNameChange: (name: string) => void;
  readonly onWorkspaceBlur: () => void;
  readonly onCwdChange: (nextCwd: string) => void;
  readonly onCwdBlur: () => void;
  readonly onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
}

/**
 * Compact top bar above the onboarding/new-session composer for switching
 * the active working folder and workspace via clean inline popovers.
 */
export function TargetSelectors({
  workspaces,
  selectedWorkspaceId,
  selectedWorkspace,
  creatingWorkspace,
  newWorkspaceName,
  workspaceError,
  folderChoices,
  cwd,
  folderError,
  serverCwd,
  folderPopoverOpen,
  workspacePopoverOpen,
  browserOpen,
  loadDirs,
  createDir,
  onFolderPopoverOpenChange,
  onWorkspacePopoverOpenChange,
  onBrowserOpenChange,
  onChooseWorkspace,
  onToggleCreateWorkspace,
  onNewWorkspaceNameChange,
  onWorkspaceBlur,
  onCwdChange,
  onCwdBlur,
  onCreateWorktree,
}: TargetSelectorsProps) {
  const trimmedCwd = cwd.trim();
  const folderLabel = trimmedCwd === '' ? 'Select folder' : folderName(trimmedCwd);
  const showNewWorkspaceInput = workspaces.length === 0 || creatingWorkspace;
  const workspaceLabel = showNewWorkspaceInput
    ? newWorkspaceName.trim() || 'New workspace'
    : (selectedWorkspace?.name ?? 'Select workspace');

  return (
    <div className="mb-2 flex flex-wrap items-center gap-1 px-0.5">
      <Popover
        open={folderPopoverOpen}
        onOpenChange={(open) => {
          onFolderPopoverOpenChange(open);
          if (!open) onBrowserOpenChange(false);
        }}
      >
        <PopoverTrigger
          id="new-session-folder-trigger"
          variant="ghost"
          size="xs"
          aria-label={`Working folder: ${folderLabel}`}
          title={trimmedCwd === '' ? 'Choose working folder' : trimmedCwd}
          className={cn(
            'h-7 max-w-56 gap-1.5 rounded-lg px-2 text-ui-sm font-medium text-muted-foreground hover:text-foreground',
            folderError !== null ? 'text-destructive' : '',
          )}
        >
          <FolderSimple size={14} className="shrink-0 opacity-80" aria-hidden="true" />
          <span className="min-w-0 truncate">{folderLabel}</span>
          <CaretDown size={11} className="shrink-0 opacity-65" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverContent
          side="bottom"
          align="start"
          className="w-[min(30rem,calc(100vw-24px))] space-y-2.5 p-3"
        >
          {browserOpen ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => onBrowserOpenChange(false)}
                  className="-ml-1 gap-1 px-1.5 text-muted-foreground hover:text-foreground"
                >
                  <ArrowLeft size={12} aria-hidden="true" />
                  <span>Back</span>
                </Button>
                <span className="text-ui-xs font-medium text-muted-foreground">Browse folders</span>
              </div>
              <FolderBrowser
                loadDirs={loadDirs}
                createDir={createDir}
                initialPath={trimmedCwd || serverCwd}
                selectedPaths={trimmedCwd ? [trimmedCwd] : []}
                selectCurrentLabel="Use folder"
                onSelect={(picked) => {
                  onCwdChange(picked);
                  onBrowserOpenChange(false);
                  onFolderPopoverOpenChange(false);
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
                  id="new-session-cwd"
                  value={cwd}
                  required
                  aria-required="true"
                  aria-invalid={folderError !== null ? true : undefined}
                  aria-describedby={folderError !== null ? 'new-session-cwd-error' : undefined}
                  onChange={(event) => onCwdChange(event.target.value)}
                  onBlur={onCwdBlur}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && cwd.trim() !== '') {
                      event.preventDefault();
                      onFolderPopoverOpenChange(false);
                    }
                  }}
                  placeholder={serverCwd || '/path/to/project'}
                  spellCheck={false}
                  autoComplete="off"
                  className="h-8 font-mono text-ui-xs touch-or-compact:text-base"
                />
                {folderError === null ? null : (
                  <p id="new-session-cwd-error" role="alert" className="text-ui-2xs text-destructive">
                    {folderError}
                  </p>
                )}
              </div>

              {folderChoices.length > 0 ? (
                <div className="space-y-1">
                  <div className="text-ui-2xs font-medium text-muted-foreground">Recent folders</div>
                  <div className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
                    {folderChoices.map((path) => (
                      <OptionListItem
                        key={path}
                        label={folderName(path)}
                        description={shortPath(path, 3)}
                        descriptionMono
                        selected={trimmedCwd === path}
                        onClick={() => {
                          onCwdChange(path);
                          onFolderPopoverOpenChange(false);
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
                  onClick={() => onBrowserOpenChange(true)}
                  className="gap-1.5"
                >
                  <FolderOpen size={13} aria-hidden="true" />
                  <span>Browse…</span>
                </Button>
                {onCreateWorktree !== undefined && selectedWorkspace && trimmedCwd !== '' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      onFolderPopoverOpenChange(false);
                      onCreateWorktree(selectedWorkspace);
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

      <Popover open={workspacePopoverOpen} onOpenChange={onWorkspacePopoverOpenChange}>
        <PopoverTrigger
          id="new-session-workspace-trigger"
          variant="ghost"
          size="xs"
          aria-label={`Workspace: ${workspaceLabel}`}
          className={cn(
            'h-7 max-w-48 gap-1.5 rounded-lg px-2 text-ui-sm font-medium text-muted-foreground hover:text-foreground',
            workspaceError !== null ? 'text-destructive' : '',
          )}
        >
          <Laptop size={14} className="shrink-0 opacity-80" aria-hidden="true" />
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
                {workspaces.length > 0 ? (
                  <IconButton
                    label="Choose existing workspace"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onToggleCreateWorkspace(false)}
                    className="size-6"
                  >
                    <X size={12} aria-hidden="true" />
                  </IconButton>
                ) : null}
              </div>
              <Input
                id="new-session-workspace-name"
                value={newWorkspaceName}
                required
                aria-required="true"
                aria-invalid={workspaceError !== null ? true : undefined}
                aria-describedby={workspaceError !== null ? 'new-session-workspace-error' : undefined}
                onChange={(event) => onNewWorkspaceNameChange(event.target.value)}
                onBlur={onWorkspaceBlur}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && newWorkspaceName.trim() !== '') {
                    event.preventDefault();
                    onWorkspacePopoverOpenChange(false);
                  }
                }}
                placeholder="e.g. Work, Personal, Research"
                autoComplete="off"
                className="h-8 text-ui-xs touch-or-compact:text-base"
              />
              {workspaceError === null ? null : (
                <p id="new-session-workspace-error" role="alert" className="text-ui-2xs text-destructive">
                  {workspaceError}
                </p>
              )}
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={newWorkspaceName.trim() === ''}
                  onClick={() => onWorkspacePopoverOpenChange(false)}
                >
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="text-ui-xs font-medium text-foreground">Workspace</div>
              <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
                {workspaces.map((ws) => (
                  <OptionListItem
                    key={ws.id}
                    label={ws.name}
                    selected={ws.id === selectedWorkspaceId}
                    onClick={() => {
                      onChooseWorkspace(ws.id);
                      onWorkspacePopoverOpenChange(false);
                    }}
                  />
                ))}
              </div>
              <div className="border-t border-border/60 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => onToggleCreateWorkspace(true)}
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

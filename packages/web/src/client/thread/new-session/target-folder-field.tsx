import { FolderOpen, FolderPlus, GitBranch, X } from '@phosphor-icons/react';
import { Field } from '@/components/field.tsx';
import { FolderBrowser } from '@/components/folder-browser.tsx';
import { IconButton } from '@/components/icon-button.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import type { FsDirsResponse, Workspace } from '../../../shared/api.ts';
import { folderName } from '../../lib/format.ts';

interface TargetFolderFieldProps {
  readonly workspaces: readonly Workspace[];
  readonly selectedWorkspaceId: string;
  readonly selectedWorkspace: Workspace | undefined;
  readonly creatingWorkspace: boolean;
  readonly newWorkspaceName: string;
  readonly folderChoices: readonly string[];
  readonly cwd: string;
  readonly serverCwd: string | undefined;
  readonly browserOpen: boolean;
  readonly loadDirs: (path?: string) => Promise<FsDirsResponse>;
  readonly onChooseWorkspace: (nextId: string) => void;
  readonly onToggleCreateWorkspace: (creating: boolean) => void;
  readonly onNewWorkspaceNameChange: (name: string) => void;
  readonly onCwdChange: (nextCwd: string) => void;
  readonly onToggleBrowser: (open?: boolean) => void;
  readonly onSubmitEnter: () => void;
  readonly onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
}

export function TargetFolderField({
  workspaces,
  selectedWorkspaceId,
  selectedWorkspace,
  creatingWorkspace,
  newWorkspaceName,
  folderChoices,
  cwd,
  serverCwd,
  browserOpen,
  loadDirs,
  onChooseWorkspace,
  onToggleCreateWorkspace,
  onNewWorkspaceNameChange,
  onCwdChange,
  onToggleBrowser,
  onSubmitEnter,
  onCreateWorktree,
}: TargetFolderFieldProps) {
  const showNewInput = workspaces.length === 0 || creatingWorkspace;

  return (
    <>
      <Field
        label="Workspace"
        hint={workspaces.length === 0 ? 'Create your first workspace to own this conversation.' : undefined}
      >
        {showNewInput ? (
          <div className="flex items-center gap-2">
            <Input
              id="new-session-workspace-name"
              aria-label="New workspace name"
              value={newWorkspaceName}
              onChange={(event) => onNewWorkspaceNameChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  onSubmitEnter();
                }
              }}
              placeholder="e.g. Work, Personal, Research"
              autoComplete="off"
              className="min-w-0 flex-1"
            />
            {workspaces.length > 0 ? (
              <IconButton
                label="Use existing workspace"
                variant="outline"
                size="icon-sm"
                onClick={() => onToggleCreateWorkspace(false)}
                className="size-9 shrink-0"
              >
                <X size={14} aria-hidden="true" />
              </IconButton>
            ) : null}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <Select
                id="new-session-workspace"
                aria-label="Workspace"
                value={selectedWorkspaceId}
                onValueChange={onChooseWorkspace}
              >
                {workspaces.map((ws) => (
                  <SelectItem key={ws.id} value={ws.id}>
                    {ws.name}
                  </SelectItem>
                ))}
              </Select>
            </div>
            <IconButton
              label="New workspace"
              variant="outline"
              size="icon-sm"
              onClick={() => onToggleCreateWorkspace(true)}
              className="size-9 shrink-0"
            >
              <FolderPlus size={15} aria-hidden="true" />
            </IconButton>
          </div>
        )}
      </Field>

      <Field label="Folder">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="new-session-cwd"
              value={cwd}
              onChange={(event) => onCwdChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  onSubmitEnter();
                }
              }}
              placeholder={serverCwd ?? '/path/to/project'}
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 basis-full compact:basis-auto compact:min-w-[10rem] flex-1 font-mono compact:text-ui-sm"
            />
            {folderChoices.length > 0 && !browserOpen ? (
              <div className="w-28 shrink-0">
                <Select
                  aria-label="Recent folders"
                  placeholder="Recent…"
                  value={folderChoices.includes(cwd.trim()) ? cwd.trim() : ''}
                  onValueChange={(next) => {
                    if (next !== '') onCwdChange(next);
                  }}
                >
                  <SelectItem value="">Recent…</SelectItem>
                  {folderChoices.map((path) => (
                    <SelectItem key={path} value={path} title={path}>
                      {folderName(path)}
                    </SelectItem>
                  ))}
                </Select>
              </div>
            ) : null}
            <Button
              type="button"
              variant={browserOpen ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => onToggleBrowser()}
              className="h-9 shrink-0 gap-1.5"
            >
              <FolderOpen size={13} aria-hidden="true" />
              <span>Browse</span>
            </Button>
            {onCreateWorktree !== undefined && selectedWorkspace && cwd.trim() !== '' ? (
              <IconButton
                label="New worktree"
                variant="outline"
                size="icon-sm"
                onClick={() => onCreateWorktree(selectedWorkspace)}
                className="size-9 shrink-0"
              >
                <GitBranch size={15} aria-hidden="true" />
              </IconButton>
            ) : null}
          </div>

          {browserOpen ? (
            <FolderBrowser
              loadDirs={loadDirs}
              initialPath={cwd.trim() || serverCwd}
              selectedPaths={cwd.trim() ? [cwd.trim()] : []}
              selectCurrentLabel="Use folder"
              onSelect={(picked) => {
                onCwdChange(picked);
                onToggleBrowser(false);
              }}
            />
          ) : null}
        </div>
      </Field>
    </>
  );
}

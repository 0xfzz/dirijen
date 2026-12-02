import { FolderOpen, FolderPlus, GitBranch } from '@phosphor-icons/react';
import { Field } from '@/components/field.tsx';
import { FolderBrowser } from '@/components/folder-browser.tsx';
import { IconButton } from '@/components/icon-button.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import type { FsDirsResponse, Subworkspace, Workspace } from '../../../shared/api.ts';
import { folderName } from '../../lib/format.ts';

interface TargetFolderFieldProps {
  readonly workspaces: readonly Workspace[];
  readonly selectedWorkspaceId: string;
  readonly selectedWorkspace: Workspace | undefined;
  readonly subworkspaceChoices: readonly Subworkspace[];
  readonly folderChoices: readonly string[];
  readonly cwd: string;
  readonly serverCwd: string | undefined;
  readonly customCwdMode: boolean;
  readonly browserOpen: boolean;
  readonly loadDirs: (path?: string) => Promise<FsDirsResponse>;
  readonly onChooseWorkspace: (nextId: string) => void;
  readonly onCwdChange: (nextCwd: string) => void;
  readonly onSetCustomCwdMode: (custom: boolean) => void;
  readonly onToggleBrowser: (open?: boolean) => void;
  readonly onSubmitEnter: () => void;
  readonly onCreateWorkspace?: (() => void) | undefined;
  readonly onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
}

export function TargetFolderField({
  workspaces,
  selectedWorkspaceId,
  selectedWorkspace,
  subworkspaceChoices,
  folderChoices,
  cwd,
  serverCwd,
  customCwdMode,
  browserOpen,
  loadDirs,
  onChooseWorkspace,
  onCwdChange,
  onSetCustomCwdMode,
  onToggleBrowser,
  onSubmitEnter,
  onCreateWorkspace,
  onCreateWorktree,
}: TargetFolderFieldProps) {
  return (
    <>
      {workspaces.length > 0 || onCreateWorkspace !== undefined ? (
        <Field label="Workspace">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <Select
                id="new-session-workspace"
                aria-label="Workspace"
                value={selectedWorkspaceId}
                onValueChange={onChooseWorkspace}
              >
                <SelectItem value="">Any folder</SelectItem>
                {workspaces.map((ws) => (
                  <SelectItem key={ws.id} value={ws.id}>
                    {ws.name}
                    {(ws.folders?.length ?? 1) > 1 ? ` (${ws.folders.length} folders)` : ''}
                  </SelectItem>
                ))}
              </Select>
            </div>
            {onCreateWorkspace === undefined ? null : (
              <IconButton
                label="New workspace"
                variant="outline"
                size="icon-sm"
                onClick={onCreateWorkspace}
                className="size-9 shrink-0"
              >
                <FolderPlus size={15} aria-hidden="true" />
              </IconButton>
            )}
          </div>
        </Field>
      ) : null}

      <Field label={subworkspaceChoices.length > 1 ? 'Folder or branch' : 'Folder'}>
        <div className="space-y-2">
          {selectedWorkspace && subworkspaceChoices.length > 0 && !customCwdMode && !browserOpen ? (
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Select
                  id="new-session-subworkspace"
                  aria-label="Workspace folder or worktree"
                  value={
                    subworkspaceChoices.some((sub) => sub.cwd === cwd.trim())
                      ? cwd.trim()
                      : (subworkspaceChoices[0]?.cwd ?? '')
                  }
                  onValueChange={(next) => {
                    if (next === '__custom__') {
                      onSetCustomCwdMode(true);
                    } else {
                      onCwdChange(next);
                    }
                  }}
                >
                  {subworkspaceChoices.map((sub) => {
                    const suffix =
                      sub.kind === 'worktree' ? ' (worktree)' : sub.branch ? ` (${sub.branch})` : '';
                    return (
                      <SelectItem key={sub.cwd} value={sub.cwd} title={sub.cwd}>
                        {sub.name}
                        {suffix}
                      </SelectItem>
                    );
                  })}
                  <SelectItem value="__custom__">Other folder path…</SelectItem>
                </Select>
              </div>
              <IconButton
                label="Browse folders"
                variant="outline"
                size="icon-sm"
                onClick={() => onToggleBrowser(true)}
                className="size-9 shrink-0"
              >
                <FolderOpen size={15} aria-hidden="true" />
              </IconButton>
              {onCreateWorktree !== undefined &&
              subworkspaceChoices.some((sub) => sub.repoRoot !== undefined || sub.branch !== undefined) ? (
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
          ) : (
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
                className="min-w-[10rem] flex-1 font-mono text-ui-sm"
              />
              {selectedWorkspaceId === '' && folderChoices.length > 0 && !browserOpen ? (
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
            </div>
          )}

          {browserOpen ? (
            <FolderBrowser
              loadDirs={loadDirs}
              initialPath={cwd.trim() || selectedWorkspace?.cwd || serverCwd}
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

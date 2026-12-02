import { FolderOpen, FolderSimple, GitBranch, Plus, Trash } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Field } from '@/components/field.tsx';
import { FolderBrowser } from '@/components/folder-browser.tsx';
import { IconButton } from '@/components/icon-button.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import type { Workspace } from '../../shared/api.ts';
import { useSystemApi, useWorkspaceApi } from '../hooks/app-context.tsx';
import { folderName, shortPath } from '../lib/format.ts';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';

export interface WorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` creates a new workspace; a `Workspace` edits its name and folders. */
  workspace: Workspace | null;
  /** Suggested recent folders that can be added in one click. */
  recentFolders?: readonly string[];
  /** Starting directory when browsing folders visually. */
  browseStartPath?: string | undefined;
  onSaved?: ((workspace: Workspace) => void) | undefined;
  onDeleted?: ((workspaceId: string) => void) | undefined;
  onOpenNewWorktree?: ((workspace: Workspace) => void) | undefined;
}

function normalizeInputFolders(list: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const trimmed = raw.trim();
    if (trimmed === '' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Create or edit a workspace: group one or more project folders under a name.
 * Supports browsing directories visually, quick-adding recent folders, or
 * pasting paths directly. Linked git worktrees are discovered automatically.
 */
export function WorkspaceDialog({
  open,
  onOpenChange,
  workspace,
  recentFolders = [],
  browseStartPath,
  onSaved,
  onDeleted,
  onOpenNewWorktree,
}: WorkspaceDialogProps) {
  const client = useWorkspaceApi();
  const systemApi = useSystemApi();
  const toast = useToast();
  const isEditing = workspace !== null;

  const [name, setName] = useState('');
  const [folders, setFolders] = useState<string[]>([]);
  const [draftFolder, setDraftFolder] = useState('');
  const [browserOpen, setBrowserOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (!open) {
      setDraftFolder('');
      setBrowserOpen(false);
      setConfirmDelete(false);
      setRefusal(null);
      return;
    }
    if (workspace) {
      setName(workspace.name);
      setFolders(workspace.folders.length > 0 ? workspace.folders : [workspace.cwd]);
      setDraftFolder('');
    } else {
      // Do not force-add a default folder on create; let the user pick from
      // visual browse, quick-add suggestions, or pasted paths.
      setName('');
      setFolders([]);
      setDraftFolder('');
      setBrowserOpen(false);
    }
    setConfirmDelete(false);
    setRefusal(null);
  }, [open, workspace]);

  const loadDirs = useCallback((path?: string) => systemApi.fsDirs(path), [systemApi]);

  const toggleOrAddFolder = (candidate: string): void => {
    const clean = candidate.trim();
    if (clean === '') return;
    setFolders((prev) => normalizeInputFolders([...prev, clean]));
    setRefusal(null);
  };

  const addDraftFolder = (): void => {
    const candidate = draftFolder.trim();
    if (candidate === '') return;
    toggleOrAddFolder(candidate);
    setDraftFolder('');
  };

  const removeFolder = (target: string): void => {
    setFolders((prev) => {
      if (isEditing && prev.length <= 1) return prev;
      return prev.filter((item) => item !== target);
    });
  };

  const effectiveFolders = useMemo(
    () => normalizeInputFolders([...folders, draftFolder]),
    [draftFolder, folders],
  );

  const quickAddFolders = useMemo(() => {
    const existing = new Set(effectiveFolders);
    return recentFolders.filter((path) => path.trim() !== '' && !existing.has(path)).slice(0, 6);
  }, [effectiveFolders, recentFolders]);

  const detectedWorktrees = useMemo(() => {
    if (!workspace?.subworkspaces) return [];
    return workspace.subworkspaces.filter((sub) => sub.kind === 'worktree' || sub.branch !== undefined);
  }, [workspace]);

  const save = (): void => {
    if (pending || effectiveFolders.length === 0) return;
    setPending(true);
    setRefusal(null);
    const trimmedName = name.trim();

    const request = isEditing
      ? client.updateWorkspace(workspace.id, {
          ...(trimmedName !== '' ? { name: trimmedName } : {}),
          folders: effectiveFolders,
        })
      : client.createWorkspace({
          ...(trimmedName !== '' ? { name: trimmedName } : {}),
          folders: effectiveFolders,
        });

    void request
      .then((saved) => {
        onSaved?.(saved);
        onOpenChange(false);
        toast.push(
          isEditing ? `Workspace “${saved.name}” updated.` : `Workspace “${saved.name}” created.`,
          'success',
        );
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(false));
  };

  const remove = (): void => {
    if (!workspace || pending) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setPending(true);
    setRefusal(null);
    void client
      .deleteWorkspace(workspace.id)
      .then(() => {
        onDeleted?.(workspace.id);
        onOpenChange(false);
        toast.push(`Workspace “${workspace.name}” removed.`, 'success');
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(false));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      aria-label={isEditing ? 'Edit workspace' : 'New workspace'}
    >
      <DialogHeader>
        <DialogTitle>{isEditing ? `Edit “${workspace.name}”` : 'Create workspace'}</DialogTitle>
        <DialogClose label="Close workspace dialog" onClick={() => onOpenChange(false)} />
      </DialogHeader>

      <DialogBody>
        <div className="space-y-4 pt-1">
          <RefusalNotice refusal={refusal} />

          <Field label="Workspace name" hint="Optional when creating — defaults to the primary folder name.">
            <Input
              id="workspace-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  save();
                }
              }}
              placeholder={effectiveFolders[0] ? folderName(effectiveFolders[0]) : 'e.g. Fullstack app'}
              autoComplete="off"
            />
          </Field>

          <Field
            label={folders.length > 0 ? `Folders (${folders.length})` : 'Folders'}
            hint="Combine one or more folders. Linked git worktrees are detected automatically."
          >
            <div className="space-y-2">
              {folders.length > 0 ? (
                <ul className="divide-y divide-border rounded-lg border border-border bg-background/60">
                  {folders.map((folder, index) => (
                    <li key={folder} className="flex items-center gap-2 px-2.5 py-1.5">
                      <FolderSimple size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-ui-sm font-medium text-foreground">
                            {folderName(folder)}
                          </span>
                          {index === 0 ? (
                            <Badge variant="secondary" size="sm">
                              primary
                            </Badge>
                          ) : null}
                        </div>
                        <div className="truncate font-mono text-ui-2xs text-muted-foreground" title={folder}>
                          {shortPath(folder, 4)}
                        </div>
                      </div>
                      <IconButton
                        label={`Remove ${folderName(folder)}`}
                        size="icon-sm"
                        disabled={isEditing && folders.length <= 1}
                        onClick={() => removeFolder(folder)}
                        className="shrink-0 text-muted-foreground hover:text-destructive disabled:opacity-40"
                      >
                        <Trash size={13} aria-hidden="true" />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="workspace-add-folder"
                  value={draftFolder}
                  onChange={(event) => setDraftFolder(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addDraftFolder();
                    }
                  }}
                  placeholder="/path/to/project/folder"
                  spellCheck={false}
                  autoComplete="off"
                  className="min-w-[10rem] flex-1 font-mono text-ui-sm"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={draftFolder.trim() === ''}
                  onClick={addDraftFolder}
                  className="h-9 shrink-0 gap-1"
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>Add</span>
                </Button>
                <Button
                  type="button"
                  variant={browserOpen ? 'secondary' : 'outline'}
                  size="sm"
                  onClick={() => setBrowserOpen((openState) => !openState)}
                  className="h-9 shrink-0 gap-1.5"
                >
                  <FolderOpen size={13} aria-hidden="true" />
                  <span>Browse</span>
                </Button>
              </div>

              {browserOpen ? (
                <FolderBrowser
                  loadDirs={loadDirs}
                  initialPath={folders[0] ?? browseStartPath}
                  selectedPaths={effectiveFolders}
                  selectCurrentLabel="Add folder"
                  onSelect={toggleOrAddFolder}
                />
              ) : quickAddFolders.length > 0 ? (
                <Select
                  aria-label="Quick add recent folder"
                  placeholder="Or pick from recent folders…"
                  value=""
                  onValueChange={(next) => {
                    if (next !== '') toggleOrAddFolder(next);
                  }}
                  className="h-8 min-h-8 text-ui-xs"
                >
                  <SelectItem value="">Or pick from recent folders…</SelectItem>
                  {quickAddFolders.map((path) => (
                    <SelectItem key={path} value={path} title={path}>
                      {folderName(path)} — {shortPath(path, 3)}
                    </SelectItem>
                  ))}
                </Select>
              ) : null}
            </div>
          </Field>

          {isEditing && (detectedWorktrees.length > 0 || onOpenNewWorktree !== undefined) ? (
            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-3 text-ui-xs">
              <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                <GitBranch size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {detectedWorktrees.length > 0
                    ? `Branches: ${detectedWorktrees.map((sub) => sub.name).join(', ')}`
                    : 'No git branches detected'}
                </span>
              </div>
              {onOpenNewWorktree === undefined || !workspace ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenNewWorktree(workspace);
                  }}
                  className="shrink-0 gap-1"
                >
                  <Plus size={11} aria-hidden="true" />
                  <span>New worktree</span>
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </DialogBody>

      <DialogFooter className="sm:justify-between">
        <div>
          {isEditing ? (
            <Button
              type="button"
              variant={confirmDelete ? 'destructive' : 'ghost'}
              onClick={remove}
              disabled={pending}
            >
              {confirmDelete ? 'Confirm remove workspace' : 'Remove workspace'}
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={save}
            disabled={pending || effectiveFolders.length === 0 || (isEditing && name.trim() === '')}
          >
            {pending ? 'Saving…' : isEditing ? 'Save workspace' : 'Create workspace'}
          </Button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}

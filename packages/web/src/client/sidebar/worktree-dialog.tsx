import type { Subworkspace, Workspace } from '@dirijen/web-sdk';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Overridable,
  Select,
  SelectItem,
  useToast,
} from '@dirijen/web-sdk/ui';
import { folderName, shortPath } from '@dirijen/web-sdk/ui/format';
import { GitBranch } from '@phosphor-icons/react';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaceApi } from '../hooks/app-context.tsx';
import { shouldShowFieldError, validateGitBranchName } from '../lib/form-validation.ts';
import { type Refusal, RefusalNotice, refusalOf } from '../thread/controls/refusal.tsx';

export interface WorktreeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: Workspace | null;
  candidateFolders?: readonly string[];
  defaultRepoCwd?: string | undefined;
  onCreated?: ((workspace: Workspace, subworkspace: Subworkspace) => void) | undefined;
}

/**
 * Create a new linked git worktree (and branch) under one of a session's git
 * repositories so parallel conversations do not step on each other's files.
 */
export function WorktreeDialog({
  open,
  onOpenChange,
  workspace,
  candidateFolders = [],
  defaultRepoCwd,
  onCreated,
}: WorktreeDialogProps) {
  const client = useWorkspaceApi();
  const toast = useToast();
  const branchInputRef = useRef<HTMLInputElement>(null);
  const baseInputRef = useRef<HTMLInputElement>(null);

  const gitRoots = useMemo(() => {
    const roots: Array<{ cwd: string; label: string }> = [];
    const seen = new Set<string>();
    for (const folder of [defaultRepoCwd, ...candidateFolders]) {
      if (!folder) continue;
      const trimmed = folder.trim();
      if (trimmed === '' || seen.has(trimmed)) continue;
      seen.add(trimmed);
      roots.push({ cwd: trimmed, label: folderName(trimmed) });
    }
    return roots;
  }, [candidateFolders, defaultRepoCwd]);

  const [repoCwd, setRepoCwd] = useState('');
  const [branch, setBranch] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [branchTouched, setBranchTouched] = useState(false);
  const [baseTouched, setBaseTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (!open) {
      setBranch('');
      setBaseBranch('');
      setBranchTouched(false);
      setBaseTouched(false);
      setAttempted(false);
      setRefusal(null);
      return;
    }
    setRepoCwd(defaultRepoCwd ?? gitRoots[0]?.cwd ?? '');
    setBranchTouched(false);
    setBaseTouched(false);
    setAttempted(false);
    setRefusal(null);
  }, [defaultRepoCwd, gitRoots, open]);

  const rawBranchError = validateGitBranchName(branch, { required: true });
  const rawBaseError = validateGitBranchName(baseBranch, { required: false });
  const branchError = shouldShowFieldError(branchTouched, attempted, rawBranchError);
  const baseError = shouldShowFieldError(baseTouched, attempted, rawBaseError);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!workspace || pending) return;
    setAttempted(true);
    if (rawBranchError !== null) {
      branchInputRef.current?.focus();
      return;
    }
    if (rawBaseError !== null) {
      baseInputRef.current?.focus();
      return;
    }

    setPending(true);
    setRefusal(null);
    void client
      .createWorktree(workspace.id, {
        ...(repoCwd ? { repoCwd } : {}),
        branch: branch.trim(),
        ...(baseBranch.trim() !== '' ? { baseBranch: baseBranch.trim() } : {}),
      })
      .then(({ workspace: updated, subworkspace }) => {
        onCreated?.(updated, subworkspace);
        onOpenChange(false);
        toast.push(`Worktree “${subworkspace.name}” ready.`, 'success');
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setPending(false));
  };

  return (
    <Overridable
      id="dialog.worktree"
      props={{ open, onOpenChange, workspace, candidateFolders, defaultRepoCwd, onCreated }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="New git worktree">
          <DialogHeader>
            <div className="min-w-0 flex-1">
              <DialogTitle className="flex items-center gap-2">
                <GitBranch size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate">New isolated branch worktree</span>
              </DialogTitle>
              <DialogDescription>
                Creates a linked worktree folder next to the repo so parallel chats stay isolated.
              </DialogDescription>
            </div>
            <DialogClose label="Close new git worktree dialog" onClick={() => onOpenChange(false)} />
          </DialogHeader>

          <form noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <DialogBody>
              <div className="space-y-3 pt-1">
                <RefusalNotice refusal={refusal} />

                {gitRoots.length > 1 ? (
                  <Field label="Repository folder" htmlFor="worktree-repo" required>
                    <Select
                      id="worktree-repo"
                      searchable
                      searchPlaceholder="Search repositories…"
                      value={repoCwd}
                      onValueChange={setRepoCwd}
                      disabled={pending}
                    >
                      {gitRoots.map((root) => (
                        <SelectItem key={root.cwd} value={root.cwd} title={root.cwd}>
                          {root.label} ({shortPath(root.cwd, 2)})
                        </SelectItem>
                      ))}
                    </Select>
                  </Field>
                ) : gitRoots[0] ? (
                  <div className="break-words rounded-md border border-border bg-muted/30 px-3 py-2 text-ui-xs text-muted-foreground">
                    Repository:{' '}
                    <span className="break-all type-identifier text-foreground" title={gitRoots[0].cwd}>
                      {shortPath(gitRoots[0].cwd, 3)}
                    </span>
                  </div>
                ) : (
                  <p
                    role="status"
                    className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-ui-xs text-foreground"
                  >
                    No Git repository folder is associated with this workspace. Open a folder inside a
                    repository first.
                  </p>
                )}

                <Field label="New branch name" htmlFor="worktree-branch" required error={branchError}>
                  <Input
                    ref={branchInputRef}
                    id="worktree-branch"
                    value={branch}
                    required
                    disabled={pending}
                    onChange={(event) => setBranch(event.target.value)}
                    onBlur={() => setBranchTouched(true)}
                    placeholder="e.g. feat/auth-flow"
                    enterKeyHint="next"
                    spellCheck={false}
                    autoComplete="off"
                    autoFocus
                    className="type-identifier compact:text-ui-sm"
                  />
                </Field>

                <Field label="Base branch or commit" htmlFor="worktree-base" error={baseError}>
                  <Input
                    ref={baseInputRef}
                    id="worktree-base"
                    value={baseBranch}
                    disabled={pending}
                    onChange={(event) => setBaseBranch(event.target.value)}
                    onBlur={() => setBaseTouched(true)}
                    placeholder="Current HEAD (e.g. main)"
                    enterKeyHint="done"
                    spellCheck={false}
                    autoComplete="off"
                    className="type-identifier compact:text-ui-sm"
                  />
                </Field>
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                onClick={() => onOpenChange(false)}
                disabled={pending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !workspace || gitRoots.length === 0}>
                {pending ? 'Creating…' : 'Create worktree'}
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    />
  );
}

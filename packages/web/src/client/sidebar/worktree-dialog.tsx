import type { Subworkspace, Workspace } from '@dirijen/web-sdk';
import { Field, Input, Select, SelectItem, useToast } from '@dirijen/web-sdk/ui';
import { folderName, shortPath } from '@dirijen/web-sdk/ui/format';
import { GitBranch } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaceApi } from '../hooks/app-context.tsx';
import { validateGitBranchName } from '../lib/form-validation.ts';
import { FormDialog } from './form-dialog.tsx';
import { useDialogForm } from './use-dialog-form.ts';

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
  const form = useDialogForm<'branch' | 'base'>();
  const { reset: resetForm } = form;

  useEffect(() => {
    resetForm();
    if (!open) {
      setBranch('');
      setBaseBranch('');
      return;
    }
    setRepoCwd(defaultRepoCwd ?? gitRoots[0]?.cwd ?? '');
  }, [defaultRepoCwd, gitRoots, open, resetForm]);

  const rawBranchError = validateGitBranchName(branch, { required: true });
  const rawBaseError = validateGitBranchName(baseBranch, { required: false });
  const branchError = form.fieldError('branch', rawBranchError);
  const baseError = form.fieldError('base', rawBaseError);

  const handleSubmit = (event: Parameters<typeof form.submit>[0]): void => {
    if (!workspace) {
      event.preventDefault();
      return;
    }
    form.submit(
      event,
      [
        { error: rawBranchError, focus: () => branchInputRef.current?.focus() },
        { error: rawBaseError, focus: () => baseInputRef.current?.focus() },
      ],
      () =>
        client.createWorktree(workspace.id, {
          ...(repoCwd ? { repoCwd } : {}),
          branch: branch.trim(),
          ...(baseBranch.trim() !== '' ? { baseBranch: baseBranch.trim() } : {}),
        }),
      ({ workspace: updated, subworkspace }) => {
        onCreated?.(updated, subworkspace);
        onOpenChange(false);
        toast.push(`Worktree “${subworkspace.name}” ready.`, 'success');
      },
    );
  };

  return (
    <FormDialog
      overridableId="dialog.worktree"
      overridableProps={{ open, onOpenChange, workspace, candidateFolders, defaultRepoCwd, onCreated }}
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel="New git worktree"
      title={
        <>
          <GitBranch size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">New isolated branch worktree</span>
        </>
      }
      titleClassName="flex items-center gap-2"
      description="Creates a linked worktree folder next to the repo so parallel chats stay isolated."
      closeLabel="Close new git worktree dialog"
      refusal={form.refusal}
      pending={form.pending}
      onSubmit={handleSubmit}
      contentClassName="space-y-3 pt-1"
      submitLabel="Create worktree"
      pendingLabel="Creating…"
      submitDisabled={!workspace || gitRoots.length === 0}
    >
      {gitRoots.length > 1 ? (
        <Field label="Repository folder" htmlFor="worktree-repo" required>
          <Select
            id="worktree-repo"
            searchable
            searchPlaceholder="Search repositories…"
            value={repoCwd}
            onValueChange={setRepoCwd}
            disabled={form.pending}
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
          No Git repository folder is associated with this workspace. Open a folder inside a repository first.
        </p>
      )}

      <Field label="New branch name" htmlFor="worktree-branch" required error={branchError}>
        <Input
          ref={branchInputRef}
          id="worktree-branch"
          value={branch}
          required
          disabled={form.pending}
          onChange={(event) => setBranch(event.target.value)}
          onBlur={() => form.markTouched('branch')}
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
          disabled={form.pending}
          onChange={(event) => setBaseBranch(event.target.value)}
          onBlur={() => form.markTouched('base')}
          placeholder="Current HEAD (e.g. main)"
          enterKeyHint="done"
          spellCheck={false}
          autoComplete="off"
          className="type-identifier compact:text-ui-sm"
        />
      </Field>
    </FormDialog>
  );
}

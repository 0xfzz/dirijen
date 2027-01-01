import type { Subworkspace, Workspace } from '@dirijen/web-sdk';
import { defineSurface, Field, Input, Select, SelectItem } from '@dirijen/web-sdk/ui';
import { folderName, shortPath } from '@dirijen/web-sdk/ui/format';
import { ArrowRight, Check, CheckCircle, GitBranch } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaceApi } from '../hooks/app-context.tsx';
import { validateGitBranchName } from '../lib/form-validation.ts';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { FormDialog } from './form-dialog.tsx';
import { useDialogForm } from './use-dialog-form.ts';

export interface WorktreeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: Workspace | null;
  candidateFolders?: readonly string[];
  defaultRepoCwd?: string | undefined;
  /** The worktree exists: refresh the workspace list. Does not open a chat by itself. */
  onCreated?: ((workspace: Workspace, subworkspace: Subworkspace) => void) | undefined;
  /** The user asked to start a chat in the new worktree from the success state. */
  onOpenNewChat?: ((workspace: Workspace, subworkspace: Subworkspace) => void) | undefined;
}

interface CreatedWorktree {
  readonly workspace: Workspace;
  readonly subworkspace: Subworkspace;
}

export const WorktreeDialog = defineSurface('dialog.worktree', WorktreeDialogView);

/**
 * Create a new linked git worktree (and branch) under one of a session's git
 * repositories so parallel conversations do not step on each other's files.
 * Success stays on screen until the user opens a chat in it or closes the dialog.
 */
function WorktreeDialogView({
  open,
  onOpenChange,
  workspace,
  candidateFolders = [],
  defaultRepoCwd,
  onCreated,
  onOpenNewChat,
}: WorktreeDialogProps) {
  const client = useWorkspaceApi();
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
  const [created, setCreated] = useState<CreatedWorktree | null>(null);
  const form = useDialogForm<'branch' | 'base'>();
  const { reset: resetForm } = form;

  useEffect(() => {
    resetForm();
    if (!open) {
      setBranch('');
      setBaseBranch('');
      setCreated(null);
      return;
    }
    setRepoCwd(defaultRepoCwd ?? gitRoots[0]?.cwd ?? '');
  }, [defaultRepoCwd, gitRoots, open, resetForm]);

  const rawBranchError = validateGitBranchName(branch, { required: true });
  const rawBaseError = validateGitBranchName(baseBranch, { required: false });
  const branchError = form.fieldError('branch', rawBranchError);
  const baseError = form.fieldError('base', rawBaseError);

  const handleCreate = (event: Parameters<typeof form.submit>[0]): void => {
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
      (result) => {
        onCreated?.(result.workspace, result.subworkspace);
        setCreated(result);
      },
    );
  };

  const handleOpenNewChat = (event: Parameters<typeof form.submit>[0]): void => {
    event.preventDefault();
    if (created === null) return;
    onOpenNewChat?.(created.workspace, created.subworkspace);
    onOpenChange(false);
  };

  return (
    <FormDialog
      dialogSize="card"
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel="New isolated branch worktree"
      title="New isolated branch worktree"
      description="Creates a linked worktree folder next to the repo so parallel chats stay isolated."
      closeLabel="Close new isolated branch worktree dialog"
      refusal={null}
      pending={form.pending}
      onSubmit={created === null ? handleCreate : handleOpenNewChat}
      contentClassName="space-y-3"
      cancelLabel={created === null ? 'Cancel' : 'Close'}
      submitLabel={created === null ? 'Create worktree' : 'Open new chat here'}
      submitIcon={
        created === null ? (
          <GitBranch size={12} aria-hidden="true" />
        ) : (
          <ArrowRight size={12} aria-hidden="true" />
        )
      }
      pendingLabel="Creating worktree…"
      submitDisabled={!workspace || gitRoots.length === 0 || (created === null && rawBranchError !== null)}
    >
      {gitRoots.length > 1 ? (
        <Field label="Repository" htmlFor="worktree-repo" required>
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
        <div className="flex items-center justify-between gap-2 rounded-lg bg-sidebar px-3 py-2 text-ui-xs text-muted-foreground">
          <span className="shrink-0">Repository</span>
          <span className="flex min-w-0 items-center gap-2 text-foreground">
            <span className="truncate" title={gitRoots[0].cwd}>
              {shortPath(gitRoots[0].cwd, 3)} · git
            </span>
            <Check size={10} className="shrink-0" aria-hidden="true" />
          </span>
        </div>
      ) : (
        <p
          role="status"
          className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 type-caption text-foreground"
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
          onChange={(event) => {
            setBranch(event.target.value);
            if (form.refusal !== null) form.clearRefusal();
          }}
          onBlur={() => form.markTouched('branch')}
          placeholder="e.g. feat/auth-flow"
          enterKeyHint="next"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={form.refusal !== null ? true : undefined}
          autoFocus
        />
      </Field>

      {/* The server's refusal sits under the branch it refers to (06.13), not at the top. */}
      <RefusalNotice refusal={form.refusal} />

      {created === null ? null : (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-positive-border bg-positive-soft px-3 py-2 text-ui-xs text-foreground"
        >
          <CheckCircle size={12} className="mt-0.5 shrink-0 text-positive-foreground" aria-hidden="true" />
          <span className="min-w-0 wrap-anywhere">Worktree created · {created.subworkspace.cwd}</span>
        </div>
      )}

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
        />
      </Field>
    </FormDialog>
  );
}

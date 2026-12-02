import { GitBranch } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { Field } from '@/components/field.tsx';
import { useToast } from '@/components/toast-provider.tsx';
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
import type { Subworkspace, Workspace } from '../../shared/api.ts';
import { useWorkspaceApi } from '../hooks/app-context.tsx';
import { folderName, shortPath } from '../lib/format.ts';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';

export interface WorktreeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: Workspace | null;
  defaultRepoCwd?: string | undefined;
  onCreated?: ((workspace: Workspace, subworkspace: Subworkspace) => void) | undefined;
}

/**
 * Create a new linked git worktree (and branch) under one of a workspace's git
 * repositories so parallel conversations do not step on each other's files.
 */
export function WorktreeDialog({
  open,
  onOpenChange,
  workspace,
  defaultRepoCwd,
  onCreated,
}: WorktreeDialogProps) {
  const client = useWorkspaceApi();
  const toast = useToast();

  const gitRoots = useMemo(() => {
    if (!workspace) return [];
    const roots: Array<{ cwd: string; label: string }> = [];
    const seen = new Set<string>();
    for (const sub of workspace.subworkspaces ?? []) {
      const root = sub.repoRoot ?? (sub.branch !== undefined ? sub.cwd : undefined);
      if (!root || seen.has(root)) continue;
      seen.add(root);
      roots.push({ cwd: root, label: folderName(root) });
    }
    if (roots.length === 0) {
      for (const folder of workspace.folders.length > 0 ? workspace.folders : [workspace.cwd]) {
        if (seen.has(folder)) continue;
        seen.add(folder);
        roots.push({ cwd: folder, label: folderName(folder) });
      }
    }
    return roots;
  }, [workspace]);

  const [repoCwd, setRepoCwd] = useState('');
  const [branch, setBranch] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (!open) {
      setBranch('');
      setBaseBranch('');
      setRefusal(null);
      return;
    }
    setRepoCwd(defaultRepoCwd ?? gitRoots[0]?.cwd ?? '');
    setRefusal(null);
  }, [defaultRepoCwd, gitRoots, open]);

  const submit = (): void => {
    if (!workspace || pending || branch.trim() === '') return;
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
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="New git worktree">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <GitBranch size={16} className="text-muted-foreground" aria-hidden="true" />
          <span>New isolated branch worktree</span>
        </DialogTitle>
        <DialogClose label="Close new git worktree dialog" onClick={() => onOpenChange(false)} />
      </DialogHeader>

      <DialogBody>
        <div className="space-y-3 pt-1">
          <RefusalNotice refusal={refusal} />

          {gitRoots.length > 1 ? (
            <Field label="Repository folder">
              <Select id="worktree-repo" value={repoCwd} onValueChange={setRepoCwd}>
                {gitRoots.map((root) => (
                  <SelectItem key={root.cwd} value={root.cwd} title={root.cwd}>
                    {root.label} ({shortPath(root.cwd, 2)})
                  </SelectItem>
                ))}
              </Select>
            </Field>
          ) : gitRoots[0] ? (
            <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-ui-xs text-muted-foreground">
              Repository:{' '}
              <span className="font-mono text-foreground" title={gitRoots[0].cwd}>
                {shortPath(gitRoots[0].cwd, 3)}
              </span>
            </div>
          ) : null}

          <Field
            label="New branch name"
            hint="Creates an isolated worktree folder next to the repo so multiple chats won't conflict."
          >
            <Input
              id="worktree-branch"
              value={branch}
              onChange={(event) => setBranch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  submit();
                }
              }}
              placeholder="e.g. feat/auth-flow"
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-ui-sm"
            />
          </Field>

          <Field label="Base branch or commit" hint="Optional — defaults to current HEAD.">
            <Input
              id="worktree-base"
              value={baseBranch}
              onChange={(event) => setBaseBranch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  submit();
                }
              }}
              placeholder="e.g. main"
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-ui-sm"
            />
          </Field>
        </div>
      </DialogBody>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
          Cancel
        </Button>
        <Button type="button" onClick={submit} disabled={pending || branch.trim() === '' || !workspace}>
          {pending ? 'Creating…' : 'Create worktree'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

import { useEffect, useState } from 'react';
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
import type { Workspace } from '../../shared/api.ts';
import { useWorkspaceApi } from '../hooks/app-context.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';

export interface WorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` creates a new workspace; a `Workspace` renames or deletes it. */
  workspace: Workspace | null;
  /** Number of sessions owned by `workspace` (shown in delete confirmation). */
  sessionCount?: number;
  onSaved?: ((workspace: Workspace) => void) | undefined;
  onDeleted?: ((workspaceId: string) => void) | undefined;
}

/**
 * Create, rename, or cascade-delete a workspace container. Workspaces group
 * conversations logically without tying the workspace itself to a folder path.
 */
export function WorkspaceDialog({
  open,
  onOpenChange,
  workspace,
  sessionCount = 0,
  onSaved,
  onDeleted,
}: WorkspaceDialogProps) {
  const client = useWorkspaceApi();
  const toast = useToast();
  const isEditing = workspace !== null;

  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmDelete(false);
      setRefusal(null);
      return;
    }
    setName(workspace ? workspace.name : '');
    setConfirmDelete(false);
    setRefusal(null);
  }, [open, workspace]);

  const trimmedName = name.trim();
  const canSave = !pending && trimmedName !== '';

  const save = (): void => {
    if (!canSave) return;
    setPending(true);
    setRefusal(null);

    const request = isEditing
      ? client.updateWorkspace(workspace.id, { name: trimmedName })
      : client.createWorkspace({ name: trimmedName });

    void request
      .then((saved) => {
        onSaved?.(saved);
        onOpenChange(false);
        toast.push(
          isEditing ? `Workspace “${saved.name}” renamed.` : `Workspace “${saved.name}” created.`,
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
        toast.push(
          sessionCount > 0
            ? `Workspace “${workspace.name}” and ${sessionCount} conversation${sessionCount === 1 ? '' : 's'} removed.`
            : `Workspace “${workspace.name}” removed.`,
          'success',
        );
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

          <Field
            label="Workspace name"
            hint="Workspaces organize your conversations. Pick working folders on each session."
          >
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
              placeholder="e.g. Work, Personal, Research"
              autoComplete="off"
              autoFocus
            />
          </Field>

          {isEditing && confirmDelete && sessionCount > 0 ? (
            <p className="rounded-lg border border-destructive/30 bg-danger-soft px-3 py-2 text-ui-xs text-destructive">
              Removing this workspace permanently deletes all {sessionCount}{' '}
              {sessionCount === 1 ? 'conversation' : 'conversations'} inside it.
            </p>
          ) : null}
        </div>
      </DialogBody>

      <DialogFooter className={isEditing ? 'compact:justify-between' : undefined}>
        {isEditing ? (
          <div className="max-compact:w-full">
            <Button
              type="button"
              variant={confirmDelete ? 'destructive' : 'ghost'}
              onClick={remove}
              disabled={pending}
            >
              {confirmDelete
                ? sessionCount > 0
                  ? `Confirm remove & delete ${sessionCount} ${sessionCount === 1 ? 'chat' : 'chats'}`
                  : 'Confirm remove workspace'
                : 'Remove workspace'}
            </Button>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={!canSave}>
            {pending ? 'Saving…' : isEditing ? 'Save workspace' : 'Create workspace'}
          </Button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}

import type { Workspace } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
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
  useToast,
} from '@dirijen/web-sdk/ui';
import { WarningCircle } from '@phosphor-icons/react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useWorkspaceApi } from '../hooks/app-context.tsx';
import { shouldShowFieldError, validateRequiredText } from '../lib/form-validation.ts';
import { type Refusal, RefusalNotice, refusalOf } from '../thread/controls/refusal.tsx';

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
  const nameInputRef = useRef<HTMLInputElement>(null);
  const isEditing = workspace !== null;

  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (!open) {
      setTouched(false);
      setAttempted(false);
      setConfirmDelete(false);
      setRefusal(null);
      return;
    }
    setName(workspace ? workspace.name : '');
    setTouched(false);
    setAttempted(false);
    setConfirmDelete(false);
    setRefusal(null);
  }, [open, workspace]);

  const trimmedName = name.trim();
  const rawNameError = validateRequiredText(name, 'Workspace name');
  const nameError = shouldShowFieldError(touched, attempted, rawNameError);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (pending) return;
    setAttempted(true);
    if (rawNameError !== null) {
      nameInputRef.current?.focus();
      return;
    }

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
    <Overridable
      id="dialog.workspace"
      props={{ open, onOpenChange, workspace, sessionCount, onSaved, onDeleted }}
      fallback={() => (
        <Dialog
          open={open}
          onOpenChange={onOpenChange}
          aria-label={isEditing ? 'Edit workspace' : 'New workspace'}
        >
          <DialogHeader>
            <div className="min-w-0 flex-1">
              <DialogTitle>{isEditing ? `Edit “${workspace.name}”` : 'Create workspace'}</DialogTitle>
              <DialogDescription>
                Group conversations together; each session picks its own working folder.
              </DialogDescription>
            </div>
            <DialogClose label="Close workspace dialog" onClick={() => onOpenChange(false)} />
          </DialogHeader>

          <form noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <DialogBody>
              <div className="space-y-4 pt-1">
                <RefusalNotice refusal={refusal} />

                <Field label="Workspace name" htmlFor="workspace-name" required error={nameError}>
                  <Input
                    ref={nameInputRef}
                    id="workspace-name"
                    value={name}
                    required
                    disabled={pending}
                    onChange={(event) => setName(event.target.value)}
                    onBlur={() => setTouched(true)}
                    placeholder="e.g. Work, Personal, Research"
                    enterKeyHint="done"
                    autoComplete="off"
                    autoFocus
                  />
                </Field>

                {isEditing && confirmDelete && sessionCount > 0 ? (
                  <Alert variant="destructive">
                    <WarningCircle size={15} aria-hidden="true" />
                    <AlertDescription>
                      Removing this workspace permanently deletes all {sessionCount}{' '}
                      {sessionCount === 1 ? 'conversation' : 'conversations'} inside it.
                    </AlertDescription>
                  </Alert>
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
                    className={
                      confirmDelete
                        ? undefined
                        : 'text-destructive hover:bg-destructive-soft hover:text-destructive'
                    }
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
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => onOpenChange(false)}
                  disabled={pending}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? 'Saving…' : isEditing ? 'Save workspace' : 'Create workspace'}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    />
  );
}

import type { Workspace } from '@dirijen/web-sdk';
import { Alert, AlertDescription, Button, Field, Input, useToast } from '@dirijen/web-sdk/ui';
import { WarningCircle } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useWorkspaceApi } from '../hooks/app-context.tsx';
import { validateRequiredText } from '../lib/form-validation.ts';
import { FormDialog } from './form-dialog.tsx';
import { useDialogForm } from './use-dialog-form.ts';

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
  const [confirmDelete, setConfirmDelete] = useState(false);
  const form = useDialogForm<'name'>();
  const { reset: resetForm } = form;

  useEffect(() => {
    setConfirmDelete(false);
    resetForm();
    if (!open) return;
    setName(workspace ? workspace.name : '');
  }, [open, resetForm, workspace]);

  const trimmedName = name.trim();
  const rawNameError = validateRequiredText(name, 'Workspace name');
  const nameError = form.fieldError('name', rawNameError);

  const handleSubmit = (event: Parameters<typeof form.submit>[0]): void => {
    form.submit(
      event,
      [{ error: rawNameError, focus: () => nameInputRef.current?.focus() }],
      () =>
        workspace !== null
          ? client.updateWorkspace(workspace.id, { name: trimmedName })
          : client.createWorkspace({ name: trimmedName }),
      (saved) => {
        onSaved?.(saved);
        onOpenChange(false);
        toast.push(
          isEditing ? `Workspace “${saved.name}” renamed.` : `Workspace “${saved.name}” created.`,
          'success',
        );
      },
    );
  };

  const remove = (): void => {
    if (!workspace || form.pending) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    form.run(
      () => client.deleteWorkspace(workspace.id),
      () => {
        onDeleted?.(workspace.id);
        onOpenChange(false);
        toast.push(
          sessionCount > 0
            ? `Workspace “${workspace.name}” and ${sessionCount} conversation${sessionCount === 1 ? '' : 's'} removed.`
            : `Workspace “${workspace.name}” removed.`,
          'success',
        );
      },
    );
  };

  return (
    <FormDialog
      overridableId="dialog.workspace"
      overridableProps={{ open, onOpenChange, workspace, sessionCount, onSaved, onDeleted }}
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={isEditing ? 'Edit workspace' : 'New workspace'}
      title={isEditing ? `Edit “${workspace.name}”` : 'Create workspace'}
      description="Group conversations together; each session picks its own working folder."
      closeLabel="Close workspace dialog"
      refusal={form.refusal}
      pending={form.pending}
      onSubmit={handleSubmit}
      contentClassName="space-y-4 pt-1"
      footerClassName={isEditing ? 'compact:justify-between' : undefined}
      footerStart={
        isEditing ? (
          <div className="max-compact:w-full">
            <Button
              type="button"
              variant={confirmDelete ? 'destructive' : 'ghost'}
              onClick={remove}
              disabled={form.pending}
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
        ) : null
      }
      submitLabel={isEditing ? 'Save workspace' : 'Create workspace'}
      pendingLabel="Saving…"
    >
      <Field label="Workspace name" htmlFor="workspace-name" required error={nameError}>
        <Input
          ref={nameInputRef}
          id="workspace-name"
          value={name}
          required
          disabled={form.pending}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => form.markTouched('name')}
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
    </FormDialog>
  );
}

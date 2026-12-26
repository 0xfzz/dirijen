import {
  Button,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Textarea,
} from '@dirijen/web-sdk/ui';
import { useEffect, useState } from 'react';
import { KANBAN_LIMITS, type KanbanProjectSummary, PROJECT_KEY_RE } from './shared.ts';
import type { CreateProjectPayload, UpdateProjectPayload } from './use-kanban-board.ts';

function validateProjectName(raw: string): string | null {
  return raw.trim() === '' ? 'Project name is required.' : null;
}

function validateProjectKey(raw: string): string | null {
  const trimmed = raw.trim().toUpperCase();
  if (trimmed === '') return null;
  return PROJECT_KEY_RE.test(trimmed)
    ? null
    : 'Project key must be 2–8 uppercase letters/digits starting with a letter.';
}

export interface ProjectDialogProps {
  readonly open: boolean;
  readonly mode: 'create' | 'edit';
  readonly project: KanbanProjectSummary | null;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onCreate: (payload: CreateProjectPayload) => Promise<unknown>;
  readonly onUpdate: (projectId: string, patch: UpdateProjectPayload) => Promise<unknown>;
}

export function ProjectDialog({
  open,
  mode,
  project,
  busy,
  onClose,
  onCreate,
  onUpdate,
}: ProjectDialogProps) {
  const [name, setName] = useState('');
  const [keyText, setKeyText] = useState('');
  const [description, setDescription] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    if (mode === 'edit' && project !== null) {
      setName(project.name);
      setKeyText(project.key);
      setDescription(project.description ?? '');
    } else {
      setName('');
      setKeyText('');
      setDescription('');
    }
  }, [mode, open, project]);

  const handleSubmit = async (): Promise<void> => {
    const trimmedName = name.trim();
    const nameError = validateProjectName(trimmedName);
    if (nameError !== null) {
      setValidationError(nameError);
      return;
    }
    const keyError = mode === 'create' ? validateProjectKey(keyText) : null;
    if (keyError !== null) {
      setValidationError(keyError);
      return;
    }
    setValidationError(null);
    const trimmedDescription = description.trim();
    let res: unknown = null;
    if (mode === 'edit' && project !== null) {
      res = await onUpdate(project.id, {
        name: trimmedName,
        description: trimmedDescription === '' ? null : trimmedDescription,
      });
    } else {
      res = await onCreate({
        name: trimmedName,
        ...(keyText.trim() !== '' ? { key: keyText.trim().toUpperCase() } : {}),
        ...(trimmedDescription !== '' ? { description: trimmedDescription } : {}),
      });
    }
    if (res !== null) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)} size="sm">
      <DialogHeader>
        <DialogTitle>
          {mode === 'edit' && project ? `Edit project "${project.name}"` : 'New project'}
        </DialogTitle>
        <DialogDescription>
          {mode === 'edit' && project
            ? `Task ids stay prefixed with ${project.key}-. Each project has its own global board across all sessions.`
            : 'Each project has its own global Kanban board with independent columns, tasks, and task ids shared with agents.'}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <Field label="Name" required error={validationError}>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Website redesign"
            maxLength={KANBAN_LIMITS.maxProjectNameLength}
            disabled={busy}
          />
        </Field>
        {mode === 'create' ? (
          <Field
            label="Task prefix"
            hint="2–8 uppercase letters/digits (e.g. WEB → WEB-1). Leave empty to derive from the name."
          >
            <Input
              value={keyText}
              onChange={(event) => setKeyText(event.target.value.toUpperCase())}
              placeholder="WEB"
              maxLength={KANBAN_LIMITS.maxProjectKeyLength}
              disabled={busy}
            />
          </Field>
        ) : null}
        <Field label="Description" hint="Optional context shown in the board header.">
          <Textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="What this project tracks…"
            rows={3}
            maxLength={KANBAN_LIMITS.maxProjectDescriptionLength}
            disabled={busy}
          />
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void handleSubmit()} disabled={busy}>
          {mode === 'edit' ? 'Save project' : 'Create project'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

export interface DeleteProjectDialogProps {
  readonly open: boolean;
  readonly project: KanbanProjectSummary | null;
  readonly canDelete: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (projectId: string) => Promise<unknown>;
}

export function DeleteProjectDialog({
  open,
  project,
  canDelete,
  busy,
  onClose,
  onConfirm,
}: DeleteProjectDialogProps) {
  if (project === null) return null;
  const totalTasks = project.taskCount + project.archivedCount;

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)} size="sm" role="alertdialog">
      <DialogHeader>
        <DialogTitle>Delete project &ldquo;{project.name}&rdquo;?</DialogTitle>
        <DialogDescription>
          {canDelete
            ? `This permanently deletes the project and its ${totalTasks} task(s) across all sessions. This cannot be undone.`
            : 'At least one project must remain. Create another project before deleting this one.'}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={busy || !canDelete}
          onClick={() => {
            void onConfirm(project.id).then((res) => {
              if (res !== null) onClose();
            });
          }}
        >
          Delete project
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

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
  Select,
  SelectItem,
  Textarea,
} from '@dirijen/web-sdk/ui';
import { useEffect, useState } from 'react';
import {
  KANBAN_COLUMN_TONES,
  KANBAN_PRIORITIES,
  type KanbanColumnSummary,
  type KanbanColumnTone,
  type KanbanPriority,
  type KanbanTask,
  PRIORITY_LABELS,
  slugifyColumnId,
  TONE_LABELS,
} from './shared.ts';
import type { CreateTaskPayload, UpdateTaskPayload, UpsertColumnPayload } from './use-kanban-board.ts';

function parseLabels(raw: string): string[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

function revisionOfMutationResult(res: unknown): number | undefined {
  if (typeof res !== 'object' || res === null || !('board' in res)) return undefined;
  const board = (res as { board?: { revision?: unknown } }).board;
  return typeof board?.revision === 'number' ? board.revision : undefined;
}

export interface TaskDialogProps {
  readonly open: boolean;
  readonly mode: 'create' | 'edit';
  readonly initialColumnId: string;
  readonly task: KanbanTask | null;
  readonly columns: readonly KanbanColumnSummary[];
  readonly busy: boolean;
  readonly projectLabel?: string | undefined;
  readonly onClose: () => void;
  readonly onCreate: (payload: CreateTaskPayload) => Promise<unknown>;
  readonly onUpdate: (taskId: string, patch: UpdateTaskPayload) => Promise<unknown>;
  readonly onMove?:
    | ((taskId: string, columnId: string, index?: number, expectedRevision?: number) => Promise<unknown>)
    | undefined;
  readonly onDelete?: ((taskId: string) => Promise<unknown>) | undefined;
}

export function TaskDialog({
  open,
  mode,
  initialColumnId,
  task,
  columns,
  busy,
  projectLabel,
  onClose,
  onCreate,
  onUpdate,
  onMove,
  onDelete,
}: TaskDialogProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [columnId, setColumnId] = useState(initialColumnId);
  const [priority, setPriority] = useState<KanbanPriority>('medium');
  const [assignee, setAssignee] = useState('');
  const [labelsText, setLabelsText] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    if (mode === 'edit' && task !== null) {
      setTitle(task.title);
      setDescription(task.description);
      setColumnId(task.columnId);
      setPriority(task.priority);
      setAssignee(task.assignee ?? '');
      setLabelsText(task.labels.join(', '));
    } else {
      setTitle('');
      setDescription('');
      setColumnId(initialColumnId);
      setPriority('medium');
      setAssignee('');
      setLabelsText('');
    }
  }, [initialColumnId, mode, open, task]);

  const handleSubmit = async (): Promise<void> => {
    const trimmedTitle = title.trim();
    if (trimmedTitle === '') {
      setValidationError('Task title is required.');
      return;
    }
    setValidationError(null);
    const labels = parseLabels(labelsText);
    const trimmedAssignee = assignee.trim();
    let res: unknown = null;
    if (mode === 'edit' && task !== null) {
      res = await onUpdate(task.id, {
        title: trimmedTitle,
        description,
        priority,
        labels,
        assignee: trimmedAssignee === '' ? null : trimmedAssignee,
      });
      if (res !== null && onMove !== undefined && columnId !== task.columnId) {
        res = await onMove(task.id, columnId, undefined, revisionOfMutationResult(res));
      }
    } else {
      res = await onCreate({
        title: trimmedTitle,
        description,
        columnId,
        priority,
        labels,
        ...(trimmedAssignee !== '' ? { assignee: trimmedAssignee } : {}),
      });
    }
    if (res !== null) onClose();
  };

  const handleDelete = async (): Promise<void> => {
    if (task === null || onDelete === undefined) return;
    const res = await onDelete(task.id);
    if (res !== null) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)} size="default">
      <DialogHeader>
        <DialogTitle>{mode === 'edit' && task ? `Edit ${task.id}` : 'New task'}</DialogTitle>
        <DialogDescription>
          {projectLabel !== undefined && projectLabel !== ''
            ? `Stored globally in ${projectLabel} across all sessions. Both you and agents can read and update this task.`
            : 'Stored globally across all sessions. Both you and agents can read and update this task.'}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <Field label="Title" required error={validationError}>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Audit session recall pagination"
            disabled={busy}
          />
        </Field>
        <Field label="Description" hint="Optional context, links, or acceptance criteria.">
          <Textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Describe what needs to be done…"
            rows={4}
            disabled={busy}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Column">
            <Select
              value={columnId}
              onValueChange={setColumnId}
              placeholder="Select column"
              disabled={busy}
              className="w-full"
            >
              {columns.map((col) => (
                <SelectItem key={col.id} value={col.id}>
                  {col.title}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field label="Priority">
            <Select
              value={priority}
              onValueChange={(value) => setPriority(value as KanbanPriority)}
              disabled={busy}
              className="w-full"
            >
              {KANBAN_PRIORITIES.map((item) => (
                <SelectItem key={item} value={item}>
                  {PRIORITY_LABELS[item]}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field label="Assignee" hint="e.g. you, agent, or a role name">
            <Input
              value={assignee}
              onChange={(event) => setAssignee(event.target.value)}
              placeholder="Unassigned"
              disabled={busy}
            />
          </Field>
        </div>
        <Field label="Labels" hint="Comma-separated (max 10).">
          <Input
            value={labelsText}
            onChange={(event) => setLabelsText(event.target.value)}
            placeholder="backend, recall, urgent"
            disabled={busy}
          />
        </Field>
      </DialogBody>
      <DialogFooter className="flex items-center justify-between">
        {mode === 'edit' && task !== null && onDelete !== undefined ? (
          <Button
            type="button"
            variant="destructive"
            onClick={() => void handleDelete()}
            disabled={busy}
            className="mr-auto"
          >
            Delete task
          </Button>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={busy}>
            {mode === 'edit' ? 'Save changes' : 'Create task'}
          </Button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}

export interface ColumnDialogProps {
  readonly open: boolean;
  readonly column: KanbanColumnSummary | null;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSave: (payload: UpsertColumnPayload) => Promise<unknown>;
}

export function ColumnDialog({ open, column, busy, onClose, onSave }: ColumnDialogProps) {
  const [title, setTitle] = useState('');
  const [tone, setTone] = useState<KanbanColumnTone>('neutral');
  const [wipText, setWipText] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    if (column !== null) {
      setTitle(column.title);
      setTone(column.tone);
      setWipText(column.wipLimit !== undefined ? String(column.wipLimit) : '');
    } else {
      setTitle('');
      setTone('info');
      setWipText('');
    }
  }, [column, open]);

  const handleSubmit = async (): Promise<void> => {
    const trimmedTitle = title.trim();
    if (trimmedTitle === '') {
      setValidationError('Column title is required.');
      return;
    }
    const id = column?.id ?? slugifyColumnId(trimmedTitle);
    if (id === '') {
      setValidationError('Column title must include letters or digits.');
      return;
    }
    let wipLimit: number | null = null;
    if (wipText.trim() !== '') {
      const parsed = Number(wipText);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 999) {
        setValidationError('WIP limit must be an integer between 1 and 999.');
        return;
      }
      wipLimit = parsed;
    }
    setValidationError(null);
    const res = await onSave({ id, title: trimmedTitle, tone, wipLimit });
    if (res !== null) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)} size="sm">
      <DialogHeader>
        <DialogTitle>{column ? `Edit column "${column.title}"` : 'Add column'}</DialogTitle>
        <DialogDescription>
          Customize board columns and optional WIP limits for you and agents.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <Field label="Title" required error={validationError}>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Blocked"
            disabled={busy}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Tone">
            <Select
              value={tone}
              onValueChange={(value) => setTone(value as KanbanColumnTone)}
              disabled={busy}
              className="w-full"
            >
              {KANBAN_COLUMN_TONES.map((item) => (
                <SelectItem key={item} value={item}>
                  {TONE_LABELS[item]}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field label="WIP limit" hint="Leave empty for no limit.">
            <Input
              type="number"
              min={1}
              max={999}
              value={wipText}
              onChange={(event) => setWipText(event.target.value)}
              placeholder="No limit"
              disabled={busy}
            />
          </Field>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void handleSubmit()} disabled={busy}>
          {column ? 'Save column' : 'Add column'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

export interface DeleteColumnDialogProps {
  readonly open: boolean;
  readonly column: KanbanColumnSummary | null;
  readonly columns: readonly KanbanColumnSummary[];
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (columnId: string, moveTasksTo?: string) => Promise<unknown>;
}

export function DeleteColumnDialog({
  open,
  column,
  columns,
  busy,
  onClose,
  onConfirm,
}: DeleteColumnDialogProps) {
  const candidates = columns.filter((col) => col.id !== column?.id);
  const defaultTargetId = candidates[0]?.id ?? '';
  const [targetId, setTargetId] = useState(defaultTargetId);

  useEffect(() => {
    if (!open) return;
    setTargetId(defaultTargetId);
  }, [defaultTargetId, open]);

  if (column === null) return null;
  const totalInColumn = column.taskCount + column.archivedCount;

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)} size="sm" role="alertdialog">
      <DialogHeader>
        <DialogTitle>Delete column &ldquo;{column.title}&rdquo;?</DialogTitle>
        <DialogDescription>
          {totalInColumn > 0
            ? `This deletes the column only and moves its ${totalInColumn} task(s) to another column. To remove a single task, click the task card and choose Delete task.`
            : 'This column is empty and can be deleted safely.'}
        </DialogDescription>
      </DialogHeader>
      {totalInColumn > 0 ? (
        <DialogBody>
          <Field label="Move tasks to" required>
            <Select
              value={targetId}
              onValueChange={setTargetId}
              placeholder="Choose column"
              disabled={busy}
              className="w-full"
            >
              {candidates.map((col) => (
                <SelectItem key={col.id} value={col.id}>
                  {col.title}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </DialogBody>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={busy || (totalInColumn > 0 && targetId === '')}
          onClick={() => {
            void onConfirm(column.id, totalInColumn > 0 ? targetId : undefined).then((res) => {
              if (res !== null) onClose();
            });
          }}
        >
          Delete column
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

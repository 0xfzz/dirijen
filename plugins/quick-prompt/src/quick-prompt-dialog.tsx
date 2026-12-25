import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  IconButton,
  Input,
  Label,
  ListFrame,
  ScrollArea,
  SegmentedControl,
  Switch,
  Textarea,
} from '@dirijen/web-sdk/ui';
import {
  ArrowCounterClockwise,
  ArrowDown,
  ArrowUp,
  PaperPlaneTilt,
  PencilSimple,
  Plus,
  Trash,
} from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  MAX_LABEL_LENGTH,
  MAX_PROMPT_LENGTH,
  MAX_QUICK_PROMPTS,
  type QuickPromptAction,
  type QuickPromptItem,
} from './shared.ts';

interface QuickPromptDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly items: readonly QuickPromptItem[];
  readonly workspaceId?: string | undefined;
  readonly busySaving: boolean;
  readonly onSaveAll: (nextItems: readonly QuickPromptItem[]) => Promise<void>;
  readonly onReset: () => Promise<void>;
  /** Injectable ID generator (tests); defaults to a collision-safe random ID. */
  readonly createId?: (() => string) | undefined;
}

interface DraftFormState {
  readonly editingId: string | null;
  readonly label: string;
  readonly prompt: string;
  readonly action: QuickPromptAction;
  readonly workspaceOnly: boolean;
}

const EMPTY_FORM: DraftFormState = {
  editingId: null,
  label: '',
  prompt: '',
  action: 'insert',
  workspaceOnly: false,
};

function randomPromptId(): string | null {
  const cryptoObj = globalThis.crypto as
    | { randomUUID?: () => string; getRandomValues?: (array: Uint8Array) => Uint8Array }
    | undefined;
  if (cryptoObj === undefined) return null;
  if (typeof cryptoObj.randomUUID === 'function') return `qp-${cryptoObj.randomUUID()}`;
  if (typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    cryptoObj.getRandomValues(bytes);
    return `qp-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  }
  return null;
}

export function QuickPromptDialog({
  open,
  onOpenChange,
  items,
  workspaceId,
  busySaving,
  onSaveAll,
  onReset,
  createId,
}: QuickPromptDialogProps) {
  const [form, setForm] = useState<DraftFormState>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  // `useId`, not static ids: a composer bar mounts in every open pane, so literal
  // ids would collide and point every <label> at the first pane's fields.
  const labelFieldId = `${useId()}-quick-prompt-label`;
  const bodyFieldId = `${useId()}-quick-prompt-body`;
  const scopeFieldId = `${useId()}-quick-prompt-workspace-scope`;
  const idSequenceRef = useRef(0);
  const nextPromptId = (): string => {
    if (createId !== undefined) return createId();
    const randomId = randomPromptId();
    if (randomId !== null) return randomId;
    idSequenceRef.current += 1;
    return `${labelFieldId}-item-${idSequenceRef.current}`;
  };

  useEffect(() => {
    if (!open) {
      setForm(EMPTY_FORM);
      setError(null);
      setConfirmingDeleteId(null);
      setConfirmingReset(false);
    }
  }, [open]);

  const startEdit = (item: QuickPromptItem): void => {
    setForm({
      editingId: item.id,
      label: item.label,
      prompt: item.prompt,
      action: item.action,
      workspaceOnly: item.workspaceId !== undefined,
    });
    setError(null);
  };

  const cancelEdit = (): void => {
    setForm(EMPTY_FORM);
    setError(null);
  };

  const handleSubmitForm = (): void => {
    const label = form.label.trim().slice(0, MAX_LABEL_LENGTH);
    const prompt = form.prompt.trim().slice(0, MAX_PROMPT_LENGTH);
    if (label === '' || prompt === '') {
      setError('Both a short label and prompt text are required.');
      return;
    }
    const scopedWorkspace = form.workspaceOnly && workspaceId !== undefined ? workspaceId : undefined;

    if (form.editingId !== null) {
      const nextItems = items.map((entry) =>
        entry.id === form.editingId
          ? {
              ...entry,
              label,
              prompt,
              action: form.action,
              ...(scopedWorkspace !== undefined
                ? { workspaceId: scopedWorkspace }
                : { workspaceId: undefined }),
            }
          : entry,
      );
      setError(null);
      setForm(EMPTY_FORM);
      void onSaveAll(nextItems);
      return;
    }

    if (items.length >= MAX_QUICK_PROMPTS) {
      setError(`Maximum of ${MAX_QUICK_PROMPTS} quick prompts reached.`);
      return;
    }

    const nextItem: QuickPromptItem = {
      id: nextPromptId(),
      label,
      prompt,
      action: form.action,
      ...(scopedWorkspace !== undefined ? { workspaceId: scopedWorkspace } : {}),
    };
    setError(null);
    setForm(EMPTY_FORM);
    void onSaveAll([...items, nextItem]);
  };

  const moveItem = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const current = next[index];
    const swap = next[target];
    if (!current || !swap) return;
    next[index] = swap;
    next[target] = current;
    void onSaveAll(next);
  };

  const removeItem = (id: string): void => {
    if (form.editingId === id) setForm(EMPTY_FORM);
    setConfirmingDeleteId(null);
    void onSaveAll(items.filter((entry) => entry.id !== id));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="Manage quick prompts">
      <DialogHeader>
        <DialogTitle className="flex-1">Quick prompts</DialogTitle>
        <DialogClose label="Close quick prompts" onClick={() => onOpenChange(false)} />
      </DialogHeader>

      <DialogBody className="space-y-4">
        <Card variant="outlined" padding="compact">
          <CardContent className="space-y-2 pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-xs font-semibold text-foreground">
                {form.editingId !== null ? 'Edit quick prompt' : 'Add quick prompt'}
              </span>
              {form.editingId !== null ? (
                <Button type="button" variant="ghost" size="xs" onClick={cancelEdit} disabled={busySaving}>
                  Cancel edit
                </Button>
              ) : null}
            </div>

            <Field label="Chip label" htmlFor={labelFieldId} error={error}>
              <Input
                id={labelFieldId}
                value={form.label}
                onChange={(event) => setForm((prev) => ({ ...prev, label: event.target.value }))}
                placeholder="e.g. Run tests"
                maxLength={MAX_LABEL_LENGTH}
                className="h-8 text-ui-sm touch-or-compact:text-ui-xl"
              />
            </Field>

            <Field label="Prompt text" htmlFor={bodyFieldId} error={error}>
              <Textarea
                id={bodyFieldId}
                value={form.prompt}
                onChange={(event) => setForm((prev) => ({ ...prev, prompt: event.target.value }))}
                placeholder="Prompt filled or sent when clicked…"
                rows={3}
                maxLength={MAX_PROMPT_LENGTH}
                className="min-h-16 text-ui-sm touch-or-compact:text-ui-xl"
              />
            </Field>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <span className="text-ui-xs text-muted-foreground">Click action</span>
                <SegmentedControl
                  aria-label="Quick prompt click action"
                  value={form.action}
                  onValueChange={(next) => setForm((prev) => ({ ...prev, action: next }))}
                  options={[
                    { value: 'insert', label: 'Fill composer' },
                    { value: 'send', label: 'Send now' },
                  ]}
                />
              </div>

              {workspaceId !== undefined ? (
                <div className="flex items-center gap-2">
                  <Switch
                    id={scopeFieldId}
                    checked={form.workspaceOnly}
                    onCheckedChange={(checked) => setForm((prev) => ({ ...prev, workspaceOnly: checked }))}
                  />
                  <Label htmlFor={scopeFieldId} className="cursor-pointer text-ui-xs">
                    This workspace only
                  </Label>
                </div>
              ) : null}
            </div>

            <div className="flex justify-end pt-1">
              <Button
                type="button"
                size="sm"
                onClick={handleSubmitForm}
                disabled={busySaving}
                className="gap-1.5"
              >
                <Plus size={13} aria-hidden="true" />
                <span>{form.editingId !== null ? 'Save prompt' : 'Add prompt'}</span>
              </Button>
            </div>
          </CardContent>
        </Card>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-muted-foreground">
            <span>Saved prompts ({items.length})</span>
            <span className="touch-or-compact:hidden">Shift+click any chip to send right away</span>
          </div>

          {items.length === 0 ? (
            <EmptyState
              variant="list"
              title="No quick prompts configured"
              hint="Add one above or restore defaults."
            />
          ) : (
            <ScrollArea className="max-h-56 pr-0.5">
              <ListFrame>
                {items.map((item, idx) => (
                  <div key={item.id} className="flex items-start gap-2 px-2.5 py-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-ui-sm font-medium text-foreground">{item.label}</span>
                        {item.action === 'send' ? (
                          <Badge variant="secondary" size="sm" className="gap-1">
                            <PaperPlaneTilt size={10} aria-hidden="true" />
                            <span>Auto-send</span>
                          </Badge>
                        ) : null}
                        {item.workspaceId !== undefined ? (
                          <Badge variant="outline" size="sm">
                            Workspace
                          </Badge>
                        ) : null}
                      </div>
                      <p className="line-clamp-2 text-ui-xs text-muted-foreground">{item.prompt}</p>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconButton
                        label={`Move ${item.label} up`}
                        size="icon-sm"
                        onClick={() => moveItem(idx, -1)}
                        disabled={busySaving || idx === 0}
                      >
                        <ArrowUp size={13} aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        label={`Move ${item.label} down`}
                        size="icon-sm"
                        onClick={() => moveItem(idx, 1)}
                        disabled={busySaving || idx === items.length - 1}
                      >
                        <ArrowDown size={13} aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        label={`Edit ${item.label}`}
                        size="icon-sm"
                        onClick={() => startEdit(item)}
                        disabled={busySaving}
                      >
                        <PencilSimple size={13} aria-hidden="true" />
                      </IconButton>
                      {confirmingDeleteId === item.id ? (
                        <>
                          <Button
                            type="button"
                            variant="destructive"
                            size="xs"
                            aria-label={`Confirm delete ${item.label}`}
                            onClick={() => removeItem(item.id)}
                            disabled={busySaving}
                          >
                            Confirm
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => setConfirmingDeleteId(null)}
                            disabled={busySaving}
                          >
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <IconButton
                          label={`Delete ${item.label}`}
                          size="icon-sm"
                          onClick={() => setConfirmingDeleteId(item.id)}
                          disabled={busySaving}
                          className="text-muted-foreground hover:text-destructive"
                        >
                          <Trash size={13} aria-hidden="true" />
                        </IconButton>
                      )}
                    </div>
                  </div>
                ))}
              </ListFrame>
            </ScrollArea>
          )}
        </div>
      </DialogBody>

      <DialogFooter className="justify-between">
        {confirmingReset ? (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                setConfirmingReset(false);
                void onReset();
              }}
              disabled={busySaving}
            >
              Confirm reset
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmingReset(false)}
              disabled={busySaving}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setConfirmingReset(true)}
            disabled={busySaving}
            className="gap-1.5 text-muted-foreground"
          >
            <ArrowCounterClockwise size={13} aria-hidden="true" />
            <span>Reset defaults</span>
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
          Done
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

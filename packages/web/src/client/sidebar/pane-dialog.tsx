import { MAX_WORKSPACE_PANE_SESSIONS, type Pane, type PaneTemplateId } from '@dirijen/web-sdk';
import { getPaneTemplatesSnapshot, subscribePaneTemplates } from '@dirijen/web-sdk/client';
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
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Columns } from '@phosphor-icons/react';
import { type FormEvent, useEffect, useState, useSyncExternalStore } from 'react';
import { usePaneApi } from '../hooks/app-context.tsx';
import { shouldShowFieldError, validateRequiredText } from '../lib/form-validation.ts';
import { type Refusal, RefusalNotice, refusalOf } from '../thread/controls/refusal.tsx';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import {
  defaultTemplateForCount,
  findPaneTemplate,
  getPaneTemplateSlotCount,
  setupTemplateOptions,
} from '../thread/panes.ts';

export interface PaneDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly pane: Pane | null;
  readonly existingPaneCount: number;
  readonly initialSessionIds?: readonly string[] | undefined;
  /** Pre-selected grid template (e.g. a blueprint clicked in the sidebar). */
  readonly initialTemplate?: PaneTemplateId | undefined;
  readonly onSaved?: ((savedPane: Pane) => void) | undefined;
}

function resizeSlotsForTemplate(
  seedIds: readonly string[],
  existingSlots: readonly (string | null)[] | undefined,
  template: PaneTemplateId,
): Array<string | null> {
  const count = getPaneTemplateSlotCount(template, 2);
  const out: Array<string | null> = Array.from({ length: count }, () => null);
  if (existingSlots && existingSlots.length > 0) {
    for (let i = 0; i < Math.min(existingSlots.length, count); i += 1) {
      out[i] = existingSlots[i] ?? null;
    }
    const placed = new Set(out.filter((id): id is string => id !== null));
    for (const overflowId of existingSlots.slice(count)) {
      if (!overflowId || placed.has(overflowId)) continue;
      const openIdx = out.indexOf(null);
      if (openIdx === -1) break;
      out[openIdx] = overflowId;
      placed.add(overflowId);
    }
    return out;
  }
  for (let i = 0; i < Math.min(seedIds.length, count); i += 1) {
    out[i] = seedIds[i] ?? null;
  }
  return out;
}

/**
 * Simple prompt for creating or editing a top-level cross-workspace Pane:
 * asks only for Pane Name and Grid Template. Users populate empty grid slots
 * directly in the workspace by dragging sessions from the sidebar or clicking
 * any empty cell to select a conversation.
 */
export function PaneDialog({
  open,
  onOpenChange,
  pane,
  existingPaneCount,
  initialSessionIds,
  initialTemplate,
  onSaved,
}: PaneDialogProps) {
  useSyncExternalStore(subscribePaneTemplates, getPaneTemplatesSnapshot, getPaneTemplatesSnapshot);
  const client = usePaneApi();
  const isEditing = pane !== null;

  const [name, setName] = useState('');
  const [template, setTemplate] = useState<PaneTemplateId>('cols-2');
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (!open) {
      setTouched(false);
      setAttempted(false);
      setRefusal(null);
      return;
    }
    const defaultName = `Pane ${String.fromCharCode(65 + (existingPaneCount % 26))}`;
    setName(pane ? pane.name : defaultName);

    const seed = (pane ? pane.sessionIds : (initialSessionIds ?? [])).slice(0, MAX_WORKSPACE_PANE_SESSIONS);
    const presetTemplate: PaneTemplateId =
      pane?.settings?.template && pane.settings.template !== 'single'
        ? pane.settings.template
        : initialTemplate !== undefined && getPaneTemplateSlotCount(initialTemplate, 1) >= 2
          ? initialTemplate
          : seed.length >= 2
            ? defaultTemplateForCount(seed.length)
            : 'cols-2';
    setTemplate(presetTemplate);
    setTouched(false);
    setAttempted(false);
    setRefusal(null);
  }, [existingPaneCount, initialSessionIds, initialTemplate, open, pane]);

  const trimmedName = name.trim();
  const rawNameError = validateRequiredText(name, 'Pane name');
  const nameError = shouldShowFieldError(touched, attempted, rawNameError);
  const templates = setupTemplateOptions();

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (pending) return;
    setAttempted(true);
    if (rawNameError !== null) {
      setRefusal(null);
      requestAnimationFrame(() => document.getElementById('pane-name')?.focus());
      return;
    }

    const existingIds = pane ? pane.sessionIds : (initialSessionIds ?? []);
    const nextSlots = resizeSlotsForTemplate(existingIds, pane?.settings?.slots, template);
    const nextSessionIds = nextSlots.filter((id): id is string => id !== null);
    const prevSettings = pane?.settings;
    const templateUnchanged = prevSettings?.template === template;
    const preservedSizes = templateUnchanged && prevSettings?.sizes ? prevSettings.sizes : undefined;
    const preservedMax =
      prevSettings?.maximizedSessionId && nextSessionIds.includes(prevSettings.maximizedSessionId)
        ? prevSettings.maximizedSessionId
        : undefined;

    const nextSettings = {
      template,
      slots: nextSlots,
      ...(preservedSizes !== undefined ? { sizes: preservedSizes } : {}),
      ...(preservedMax !== undefined ? { maximizedSessionId: preservedMax } : {}),
    };

    setPending(true);
    setRefusal(null);
    const req = pane
      ? client.updatePane(pane.id, {
          name: trimmedName,
          sessionIds: nextSessionIds,
          settings: nextSettings,
        })
      : client.createPane({
          name: trimmedName,
          sessionIds: nextSessionIds,
          settings: nextSettings,
        });

    void req
      .then((savedPane) => {
        onSaved?.(savedPane);
        onOpenChange(false);
      })
      .catch((error: unknown) => {
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        setPending(false);
      });
  };

  const selectedSpec = findPaneTemplate(template);

  return (
    <Overridable
      id="pane.dialog"
      props={{ open, onOpenChange, pane, existingPaneCount, initialSessionIds, initialTemplate, onSaved }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogHeader>
            <div className="min-w-0 flex-1 space-y-0.5">
              <DialogTitle className="flex items-center gap-2">
                <Columns size={16} aria-hidden="true" />
                <span>{isEditing ? `Edit pane · ${pane.name}` : 'New pane'}</span>
              </DialogTitle>
              <DialogDescription>
                Pick a name and grid template. You can combine conversations from any workspace inside one
                pane.
              </DialogDescription>
            </div>
            <DialogClose />
          </DialogHeader>

          <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
            <DialogBody className="space-y-4">
              <RefusalNotice refusal={refusal} />

              <Field label="Pane name" htmlFor="pane-name" required error={nameError}>
                <Input
                  id="pane-name"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (refusal !== null) setRefusal(null);
                  }}
                  onBlur={() => setTouched(true)}
                  placeholder="e.g. Pane A, Frontend + API"
                  autoFocus
                />
              </Field>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-ui-xs">
                  <span className="font-medium text-foreground">Grid template</span>
                  <span className="text-ui-2xs text-muted-foreground">
                    {`${selectedSpec?.label ?? template} · ${selectedSpec?.slotCount ?? 2} slots`}
                  </span>
                </div>
                <div data-ui="pane-template-selector" className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {templates.map((item) => {
                    const selected = item.id === template;
                    return (
                      <Button
                        key={item.id}
                        type="button"
                        size="xs"
                        variant={selected ? 'secondary' : 'outline'}
                        data-ui="pane-template-option"
                        data-template-option-id={item.id}
                        aria-pressed={selected}
                        onClick={() => setTemplate(item.id)}
                        className={cn(
                          'h-auto justify-start gap-2 px-2 py-2 font-normal',
                          selected
                            ? 'border-ring bg-control text-foreground ring-1 ring-ring/40'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <PaneTemplatePreview template={item.id} size="md" className="shrink-0" />
                        <span className="min-w-0 truncate text-left text-ui-2xs font-medium">
                          {item.shortLabel}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </div>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onOpenChange(false)}
                disabled={pending}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={pending}>
                {pending ? 'Saving…' : isEditing ? 'Save pane' : 'Create pane'}
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    />
  );
}

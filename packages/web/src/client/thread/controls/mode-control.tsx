import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  Input,
  OptionListItem,
  Overridable,
  useToast,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Check } from '@phosphor-icons/react';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { handleRovingItemFocus, handleRovingListKeyDown } from '../../lib/roving-focus.ts';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { RefusalNotice } from './refusal.tsx';

export interface ModePickerBodyProps extends ControlProps<Pick<SessionApi, 'setMode'>> {
  onApplied?: (() => void) | undefined;
  /**
   * Name-only rows, no per-mode descriptions. For dense popovers (the
   * session-details panel) where the full text would double the panel's
   * height; dialogs keep the descriptions.
   */
  compact?: boolean | undefined;
}

/**
 * The approval-mode selector body, shared by the session-details (gear)
 * panel and the `+` menu's mode dialog.
 */
export function ModePickerBody({
  client,
  session,
  adapter,
  onApplied,
  compact = false,
}: ModePickerBodyProps) {
  const toast = useToast();
  const { upsertSession } = useSessionSync();
  const gate = availability(adapter, 'modes');
  const blocked = !gate.available;
  const learned = session.availableModes;
  const modes = learned.length > 0 ? learned : (adapter?.permissions.modes ?? []);

  const action = useAction();
  const [freeText, setFreeText] = useStaged(session.permissionMode ?? '');
  const busy = blocked || action.pending;

  const current = session.permissionMode ?? null;
  const currentMode = modes.find((mode) => mode.id === current);
  const selectedModeIndex = current === null ? -1 : modes.findIndex((mode) => mode.id === current);
  const defaultTabStop = current === null || selectedModeIndex < 0;
  const currentLabel = current === null ? 'Harness default' : (currentMode?.name ?? current);
  const reported = session.modeCurrent ?? null;
  const hasChoices = modes.length > 0;
  const freeTextValue = freeText.trim();
  const canApplyFreeText = freeTextValue !== '' && freeTextValue !== (current ?? '');

  const apply = (value: string | null): void => {
    action.run(async () => {
      const updated = await client.setMode(session.id, { permissionMode: value });
      upsertSession(updated);
      onApplied?.();
      const msg =
        value === null ? 'Permission mode reset to harness default.' : `Permission mode set to ${value}.`;
      toast.push(msg, 'success');
      return msg;
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-ui-xs font-medium text-foreground">Approval mode</span>
        {compact && hasChoices ? (
          <span className="min-w-0 truncate text-ui-2xs text-muted-foreground">{currentLabel}</span>
        ) : null}
      </div>

      {reported !== null && reported !== current ? (
        <div className="text-ui-xs text-muted-foreground">
          Harness reports active: <span className="font-mono text-foreground">{reported}</span>
        </div>
      ) : null}

      {blocked ? (
        <DisabledReason reason={gate.reason} />
      ) : hasChoices && compact ? (
        // Dense-panel form: every choice as a chip in one wrapping row (plus
        // the selected mode's own description as the caption below), instead
        // of one tall list row per mode. Choosing still applies immediately.
        <div className="space-y-1.5">
          <fieldset className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
            <legend className="sr-only">Approval mode</legend>
            <ModeChip
              label="Harness default"
              selected={current === null}
              disabled={busy}
              onClick={() => apply(null)}
            />
            {modes.map((mode) => (
              <ModeChip
                key={mode.id}
                label={mode.name ?? mode.id}
                selected={current === mode.id}
                disabled={busy}
                onClick={() => apply(mode.id)}
              />
            ))}
          </fieldset>
          {currentMode?.detail ? (
            <p className="text-ui-xs text-muted-foreground">{currentMode.detail}</p>
          ) : null}
        </div>
      ) : hasChoices ? (
        <div
          role="listbox"
          aria-label="Approval mode"
          data-roving-list
          onKeyDown={handleRovingListKeyDown}
          className="flex max-h-56 flex-col gap-0.5 overflow-y-auto"
        >
          <OptionListItem
            data-roving-item
            role="option"
            tabIndex={defaultTabStop ? 0 : -1}
            onFocus={handleRovingItemFocus}
            label="Harness default"
            selected={current === null}
            disabled={busy}
            onClick={() => apply(null)}
          />
          {modes.map((mode) => (
            <OptionListItem
              key={mode.id}
              data-roving-item
              role="option"
              tabIndex={current === mode.id ? 0 : -1}
              onFocus={handleRovingItemFocus}
              label={mode.name ?? mode.id}
              description={compact ? undefined : mode.detail}
              selected={current === mode.id}
              disabled={busy}
              onClick={() => apply(mode.id)}
            />
          ))}
        </div>
      ) : (
        <div className="space-y-2">
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && canApplyFreeText) apply(freeTextValue);
            }}
            className="flex items-center gap-1.5"
          >
            <Input
              aria-label="Permission mode id"
              value={freeText}
              placeholder="mode id"
              enterKeyHint="done"
              onChange={(event) => setFreeText(event.target.value)}
              disabled={busy}
              className="h-8 compact:text-ui-sm touch-or-compact:text-ui-xl"
            />
            <Button type="submit" size="sm" disabled={busy || !canApplyFreeText}>
              Set
            </Button>
          </form>
          {current !== null ? (
            <Button type="button" variant="ghost" size="xs" onClick={() => apply(null)} disabled={busy}>
              Reset to harness default
            </Button>
          ) : null}
          <p className="text-ui-xs text-muted-foreground">
            No modes listed — enter a mode id accepted by this harness.
          </p>
        </div>
      )}

      <RefusalNotice refusal={action.refusal} />
    </div>
  );
}

/** One approval-mode choice as a dense-panel chip; the selected mode's detail renders once below. */
function ModeChip({
  label,
  selected,
  disabled,
  onClick,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant={selected ? 'secondary' : 'outline'}
      size="xs"
      shape="pill"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'h-7 min-h-7 max-w-full justify-center gap-1 whitespace-nowrap px-2.5 touch-or-compact:h-11 touch-or-compact:min-h-11',
        selected && 'border-foreground/50 font-medium',
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      {selected ? <Check size={12} className="shrink-0 text-primary" aria-hidden="true" /> : null}
    </Button>
  );
}

/**
 * Modal/sheet wrapper around `ModePickerBody` used from the compact mobile `+` menu.
 */
export function ModeDialog({
  open,
  onOpenChange,
  client,
  session,
  adapter,
}: ControlProps<Pick<SessionApi, 'setMode'>> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Overridable
      id="dialog.mode"
      props={{ open, onOpenChange, client, session, adapter }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Approval mode">
          <DialogHeader>
            <DialogTitle className="flex-1">Approval mode</DialogTitle>
            <DialogClose label="Close approval mode" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogBody>
            <ModePickerBody
              client={client}
              session={session}
              adapter={adapter}
              onApplied={() => onOpenChange(false)}
            />
          </DialogBody>
        </Dialog>
      )}
    />
  );
}

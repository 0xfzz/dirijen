import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  Button,
  ChoiceChipGroup,
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  defineSurface,
  Input,
  OptionListItem,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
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
  /** False inside a sheet tab, which already names the section. */
  heading?: boolean | undefined;
}

/** Under an unset choice, what the harness says it is using. */
function currently(current: string | null, reported: string | null): string | undefined {
  return current === null && reported !== null ? `Currently ${reported}` : undefined;
}

/** A tab keeps rows short: only the chosen mode explains itself. */
function rowDetail(
  mode: { readonly id: string; readonly detail?: string | null | undefined },
  current: string | null,
  compact: boolean,
  heading: boolean,
): string | undefined {
  if (compact || (!heading && mode.id !== current)) return undefined;
  return mode.detail ?? undefined;
}

export const ModePickerBody = defineSurface('session.modePicker', ModePickerBodyView);

/**
 * The approval-mode selector body, shared by the session-details (gear)
 * panel and the `+` menu's mode dialog.
 */
function ModePickerBodyView({
  client,
  session,
  adapter,
  onApplied,
  compact = false,
  heading = true,
}: ModePickerBodyProps) {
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
      return msg;
    });
  };

  return (
    <div className="space-y-2.5">
      {heading ? (
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-ui-xs font-medium text-foreground">Approval mode</span>
          {compact && hasChoices ? (
            <span className="min-w-0 truncate text-ui-xs text-muted-foreground">{currentLabel}</span>
          ) : null}
        </div>
      ) : null}

      {reported !== null && reported !== current && (heading || current !== null) ? (
        <div className={cn('text-ui-xs text-muted-foreground', !heading && 'px-2.5')}>
          Harness reports active: <span className="type-identifier text-foreground">{reported}</span>
        </div>
      ) : null}

      {blocked ? (
        <div className={heading ? undefined : 'px-2.5'}>
          <DisabledReason reason={gate.reason} />
        </div>
      ) : hasChoices && compact ? (
        // Dense-panel form: every choice as a chip in one wrapping row (plus
        // the selected mode's own description as the caption below), instead
        // of one tall list row per mode. Choosing still applies immediately.
        <div className="space-y-1.5">
          <ChoiceChipGroup
            tone="outline"
            density="compact"
            aria-label="Approval mode"
            disabled={busy}
            showCheckWhenSelected
            selectedId={current === null ? '__harness_default__' : current}
            onSelect={(id) => apply(id === '__harness_default__' ? null : id)}
            items={[
              { id: '__harness_default__', label: 'Harness default' },
              ...modes.map((mode) => ({ id: mode.id, label: mode.name ?? mode.id })),
            ]}
          />
          {currentMode?.detail ? (
            <p className="type-caption text-muted-foreground">{currentMode.detail}</p>
          ) : null}
        </div>
      ) : hasChoices ? (
        <div
          role="listbox"
          aria-label="Approval mode"
          data-roving-list
          onKeyDown={handleRovingListKeyDown}
          className={cn('flex flex-col gap-0.5', heading && 'max-h-56 overflow-y-auto')}
        >
          <OptionListItem
            data-roving-item
            role="option"
            tabIndex={defaultTabStop ? 0 : -1}
            onFocus={handleRovingItemFocus}
            label="Harness default"
            description={heading ? undefined : currently(current, reported)}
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
              description={rowDetail(mode, current, compact, heading)}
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
            <Button type="submit" size="sm" loading={busy} disabled={!canApplyFreeText}>
              Set
            </Button>
          </form>
          {current !== null ? (
            <Button type="button" variant="ghost" size="xs" onClick={() => apply(null)} disabled={busy}>
              Reset to harness default
            </Button>
          ) : null}
          <p className="type-caption text-muted-foreground">
            No modes listed — enter a mode id accepted by this harness.
          </p>
        </div>
      )}

      <RefusalNotice refusal={action.refusal} />
    </div>
  );
}

export const ModeDialog = defineSurface('dialog.mode', ModeDialogView);

/**
 * Modal/sheet wrapper around `ModePickerBody` used from the compact mobile `+` menu.
 */
function ModeDialogView({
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
  );
}

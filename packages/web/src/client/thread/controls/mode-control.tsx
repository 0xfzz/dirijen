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
  Popover,
  PopoverContent,
  PopoverTrigger,
  useToast,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretDown, ShieldCheck } from '@phosphor-icons/react';
import { useState } from 'react';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { declaredDefaultMode, liveModeLabel } from '../../lib/live-values.ts';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { RefusalNotice } from './refusal.tsx';

export interface ModePickerBodyProps extends ControlProps<Pick<SessionApi, 'setMode'>> {
  onApplied?: (() => void) | undefined;
}

/**
 * Shared approval-mode selector body used both in `ModeChip` on wide screens
 * and in the combined mobile composer controls popover.
 */
export function ModePickerBody({ client, session, adapter, onApplied }: ModePickerBodyProps) {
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
      <div className="text-ui-xs font-medium text-foreground">Approval mode</div>

      {reported !== null && reported !== current ? (
        <div className="text-ui-2xs text-muted-foreground">
          Active: <span className="font-mono text-foreground">{reported}</span>
        </div>
      ) : null}

      {blocked ? (
        <DisabledReason reason={gate.reason} />
      ) : hasChoices ? (
        <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
          <OptionListItem
            label="Harness default"
            selected={current === null}
            disabled={busy}
            onClick={() => apply(null)}
          />
          {modes.map((mode) => (
            <OptionListItem
              key={mode.id}
              label={mode.name ?? mode.id}
              description={mode.detail}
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
              className="h-8 compact:text-ui-sm touch-or-compact:text-base"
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
          <p className="text-ui-2xs text-muted-foreground">
            No modes listed — enter a mode id accepted by this harness.
          </p>
        </div>
      )}

      <RefusalNotice refusal={action.refusal} />
    </div>
  );
}

/**
 * Compact composer toolbar chip + popover for switching the autonomy mode.
 */
export function ModeChip({
  client,
  session,
  adapter,
  className,
}: ControlProps<Pick<SessionApi, 'setMode'>> & { className?: string | undefined }) {
  const [open, setOpen] = useState(false);
  const gate = availability(adapter, 'modes');
  const blocked = !gate.available;
  const modes =
    session.availableModes.length > 0 ? session.availableModes : (adapter?.permissions.modes ?? []);
  const displayLabel = liveModeLabel(session, declaredDefaultMode(modes));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        variant="ghost"
        size="xs"
        shape="pill"
        aria-label={`Permission mode: ${displayLabel}`}
        title={blocked && gate.reason !== null ? gate.reason : `Permission mode: ${displayLabel}`}
        className={cn(
          'h-7 min-w-0 max-w-36 gap-1 px-2 text-ui-xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:h-9',
          blocked ? 'opacity-70' : '',
          className,
        )}
      >
        <ShieldCheck size={13} className="shrink-0" aria-hidden="true" />
        <span className="hidden truncate text-foreground @[400px]/thread:inline">{displayLabel}</span>
        <CaretDown size={11} className="shrink-0 opacity-70" aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-[min(16rem,calc(100vw-16px))] p-3">
        <ModePickerBody
          client={client}
          session={session}
          adapter={adapter}
          onApplied={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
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

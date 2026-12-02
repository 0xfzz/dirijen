import { CaretDown, ShieldCheck } from '@phosphor-icons/react';
import { useState } from 'react';
import { OptionListItem } from '@/components/option-item.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { cn } from '@/lib/utils.ts';
import { useSessionSync } from '../../hooks/app-context.tsx';
import type { SessionApi } from '../../lib/api.ts';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { RefusalNotice } from './refusal.tsx';

/**
 * Compact composer toolbar chip + popover for switching the autonomy mode.
 */
export function ModeChip({ client, session, adapter }: ControlProps<Pick<SessionApi, 'setMode'>>) {
  const toast = useToast();
  const { upsertSession } = useSessionSync();
  const [open, setOpen] = useState(false);
  const gate = availability(adapter, 'modes');
  const blocked = !gate.available;
  const learned = session.availableModes;
  const modes = learned.length > 0 ? learned : (adapter?.permissions.modes ?? []);

  const action = useAction();
  const [freeText, setFreeText] = useStaged(session.permissionMode ?? '');
  const busy = blocked || action.pending;

  const current = session.permissionMode ?? null;
  const reported = session.modeCurrent ?? null;
  const displayLabel = current ?? reported ?? 'Default mode';
  const hasChoices = modes.length > 0;
  const freeTextValue = freeText.trim();
  const canApplyFreeText = freeTextValue !== '' && freeTextValue !== (current ?? '');

  const apply = (value: string | null): void => {
    action.run(async () => {
      const updated = await client.setMode(session.id, { permissionMode: value });
      upsertSession(updated);
      setOpen(false);
      const msg =
        value === null ? 'Permission mode reset to harness default.' : `Permission mode set to ${value}.`;
      toast.push(msg, 'success');
      return msg;
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        variant="ghost"
        size="xs"
        aria-label={`Permission mode: ${displayLabel}`}
        title={blocked && gate.reason !== null ? gate.reason : `Permission mode: ${displayLabel}`}
        className={cn(
          'min-w-0 max-w-32 gap-0.5 px-1.5 @[480px]/thread:max-w-44 @[480px]/thread:gap-1 @[480px]/thread:px-2 text-muted-foreground touch-or-compact:min-h-7 hover:text-foreground',
          blocked ? 'opacity-70' : '',
        )}
      >
        <ShieldCheck size={13} className="shrink-0" aria-hidden="true" />
        <span className="hidden truncate @[480px]/thread:inline">{displayLabel}</span>
        <CaretDown size={11} className="shrink-0 opacity-70" aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-[min(16rem,calc(100vw-16px))] space-y-2.5 p-3">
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
            <div className="flex items-center gap-1.5">
              <Input
                aria-label="Permission mode id"
                value={freeText}
                placeholder="mode id"
                onChange={(event) => setFreeText(event.target.value)}
                disabled={busy}
                className="h-8 text-ui-sm max-compact:text-base"
              />
              <Button
                type="button"
                size="sm"
                onClick={() => apply(freeTextValue)}
                disabled={busy || !canApplyFreeText}
              >
                Set
              </Button>
            </div>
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
      </PopoverContent>
    </Popover>
  );
}

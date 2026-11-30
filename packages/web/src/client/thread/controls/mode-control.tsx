import { CaretDown, Check, ShieldCheck } from '@phosphor-icons/react';
import { useState } from 'react';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { cn } from '@/lib/utils.ts';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { RefusalNotice } from './refusal.tsx';

/**
 * Compact composer toolbar chip + popover for switching the autonomy mode.
 */
export function ModeChip({ client, session, adapter }: ControlProps) {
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
        title={blocked && gate.reason !== null ? gate.reason : `Mode: ${displayLabel}`}
        className={cn('max-w-40 text-muted-foreground hover:text-foreground', blocked ? 'opacity-70' : '')}
      >
        <ShieldCheck size={13} aria-hidden="true" className="shrink-0" />
        <span className="truncate">{displayLabel}</span>
        <CaretDown size={11} aria-hidden="true" className="shrink-0 opacity-70" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-64 space-y-2.5 p-3">
        <div className="text-ui-xs font-medium text-foreground">Permission mode</div>

        {reported !== null && reported !== current ? (
          <div className="text-ui-2xs text-muted-foreground">
            Active: <span className="font-mono text-foreground">{reported}</span>
          </div>
        ) : null}

        {blocked ? (
          <DisabledReason reason={gate.reason} />
        ) : hasChoices ? (
          <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
            <button
              type="button"
              disabled={busy}
              onClick={() => apply(null)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm transition-colors hover:bg-accent',
                current === null ? 'bg-accent/70 font-medium text-foreground' : 'text-foreground',
              )}
            >
              <span className="min-w-0 flex-1 truncate">Harness default</span>
              {current === null ? <Check size={13} aria-hidden="true" className="shrink-0" /> : null}
            </button>
            {modes.map((mode) => {
              const active = current === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  disabled={busy}
                  onClick={() => apply(mode.id)}
                  className={cn(
                    'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm transition-colors hover:bg-accent',
                    active ? 'bg-accent/70 font-medium text-foreground' : 'text-foreground',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{mode.name}</div>
                    {mode.detail === undefined ? null : (
                      <div className="line-clamp-2 text-ui-2xs font-normal text-muted-foreground">
                        {mode.detail}
                      </div>
                    )}
                  </div>
                  {active ? <Check size={13} aria-hidden="true" className="mt-0.5 shrink-0" /> : null}
                </button>
              );
            })}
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

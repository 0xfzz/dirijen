import { ArrowsClockwise, CaretDown, Sparkle } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { IconButton } from '@/components/icon-button.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { cn } from '@/lib/utils.ts';
import type { Model } from '../../../shared/api.ts';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { ModelSearchList } from './model-picker.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './refusal.tsx';

function useModelsList(
  client: ControlProps['client'],
  adapterId: string,
  listable: boolean,
  enabled: boolean,
) {
  const [models, setModels] = useState<Model[] | undefined>(undefined);
  const [listing, setListing] = useState(false);
  const [listRefusal, setListRefusal] = useState<Refusal | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled || !listable) {
      if (!listable) setModels(undefined);
      return;
    }

    let live = true;
    setListing(true);
    void client
      .adapterModels(adapterId, { refresh: nonce > 0 })
      .then((list) => {
        if (!live) return;
        setModels(list);
        setListRefusal(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setListRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setListing(false);
      });

    return () => {
      live = false;
    };
  }, [adapterId, client, enabled, listable, nonce]);

  return {
    models,
    listing,
    listRefusal,
    refresh: () => setNonce((value) => value + 1),
  };
}

/**
 * Compact composer toolbar chip + popover for choosing the next turn's model.
 */
export function ModelChip({ client, session, adapter }: ControlProps) {
  const toast = useToast();
  const { upsertSession } = useSessionSync();
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // A listed catalogue is a convenience, never the whole truth: Claude Code takes
  // a full model name as well as the aliases it documents, so the typed id stays
  // reachable even when a list exists.
  const [showFreeText, setShowFreeText] = useState(false);

  const handleOpenChange = (next: boolean): void => {
    setOpen(next);
    if (!next) {
      setSearchQuery('');
      setShowFreeText(false);
    }
  };
  const gate = availability(adapter, 'selectModel');
  const blocked = !gate.available;
  const listable = adapter?.models.listable ?? false;

  const { models, listing, listRefusal, refresh } = useModelsList(client, session.adapterId, listable, open);

  const action = useAction();
  const [freeText, setFreeText] = useStaged(session.model ?? '');
  const busy = blocked || action.pending;

  const current = session.model ?? null;
  const reported = session.activeModel ?? null;
  const displayLabel = current ?? reported ?? 'Default model';
  const hasChoices = models !== undefined && models.length > 0;
  const freeTextValue = freeText.trim();
  const canApplyFreeText = freeTextValue !== '' && freeTextValue !== (current ?? '');

  const apply = (value: string | null): void => {
    action.run(async () => {
      const updated = await client.setModel(session.id, { model: value });
      upsertSession(updated);
      handleOpenChange(false);
      const msg =
        value === null
          ? updated.activeModel === undefined
            ? 'Model reset to harness default.'
            : `Model reset to harness default (${updated.activeModel}).`
          : `Model set to ${value}.`;
      toast.push(msg, 'success');
      return msg;
    });
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        variant="ghost"
        size="xs"
        title={blocked && gate.reason !== null ? gate.reason : `Model: ${displayLabel}`}
        className={cn('max-w-44 text-muted-foreground hover:text-foreground', blocked ? 'opacity-70' : '')}
      >
        <Sparkle size={13} aria-hidden="true" className="shrink-0" />
        <span className="truncate">{displayLabel}</span>
        <CaretDown size={11} aria-hidden="true" className="shrink-0 opacity-70" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-72 space-y-2.5 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui-xs font-medium text-foreground">Model for future turns</span>
          {listable ? (
            <IconButton label="Refresh models" size="icon-sm" disabled={listing} onClick={refresh}>
              <ArrowsClockwise size={13} aria-hidden="true" className={listing ? 'animate-spin' : ''} />
            </IconButton>
          ) : null}
        </div>

        {reported !== null && reported !== current ? (
          <div className="text-ui-2xs text-muted-foreground">
            Active: <span className="font-mono text-foreground">{reported}</span>
          </div>
        ) : null}

        {blocked ? (
          <DisabledReason reason={gate.reason} />
        ) : listing && models === undefined ? (
          <div className="py-2 text-ui-xs text-muted-foreground">Loading models…</div>
        ) : hasChoices && !showFreeText ? (
          <ModelSearchList
            models={models}
            value={current}
            query={searchQuery}
            onQueryChange={setSearchQuery}
            onSelect={apply}
            disabled={busy}
            allowDirectCustom
            autoFocusSearch
            onCustomId={() => setShowFreeText(true)}
          />
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <Input
                aria-label="Model id"
                value={freeText}
                placeholder={hasChoices ? 'or a full model name' : 'model id'}
                onChange={(event) => setFreeText(event.target.value)}
                disabled={busy || listing}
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
            {hasChoices ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setShowFreeText(false)}
                disabled={busy}
              >
                Back to the listed models
              </Button>
            ) : null}
            <p className="text-ui-2xs text-muted-foreground">
              {hasChoices
                ? 'Enter any model id the CLI accepts.'
                : listable
                  ? 'No models listed — enter an id accepted by the CLI.'
                  : 'This harness does not list models — enter an id accepted by its CLI.'}
            </p>
          </div>
        )}

        <RefusalNotice refusal={action.refusal ?? listRefusal} />
      </PopoverContent>
    </Popover>
  );
}

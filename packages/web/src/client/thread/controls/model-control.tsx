import type { Model } from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi } from '@dirijen/web-sdk/client';
import { Button, Input, Popover, PopoverContent, PopoverTrigger, useToast } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsClockwise, CaretDown } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import { displayModelName, liveEffortLabel, liveModelLabel } from '../../lib/live-values.ts';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { EffortPickerBody, effortLevelsOf } from './effort-control.tsx';
import { ModelSearchList } from './model-picker.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './refusal.tsx';

function useModelsList(client: Pick<AdapterApi, 'adapterModels'>, adapterId: string, listable: boolean) {
  const [models, setModels] = useState<Model[] | undefined>(undefined);
  const [listing, setListing] = useState(false);
  const [listRefusal, setListRefusal] = useState<Refusal | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!listable) {
      setModels(undefined);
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
  }, [adapterId, client, listable, nonce]);

  return {
    models,
    listing,
    listRefusal,
    refresh: () => setNonce((value) => value + 1),
  };
}

export interface ModelPickerBodyProps extends ControlProps<Pick<SessionApi, 'setModel'>> {
  /** The catalogue, loaded by `ModelChip` so the pill can name the harness default. */
  models: readonly Model[] | undefined;
  listing: boolean;
  listRefusal: Refusal | null;
  onRefresh: () => void;
  onApplied?: (() => void) | undefined;
}

/**
 * The model-selector body inside the composer model pill (`ModelChip`): one
 * code path for picking models. Presentational — the catalogue list is owned
 * by the chip (it also feeds the pill's label), so opening the popover never
 * refetches what the toolbar already knows.
 */
export function ModelPickerBody({
  client,
  session,
  adapter,
  models,
  listing,
  listRefusal,
  onRefresh,
  onApplied,
}: ModelPickerBodyProps) {
  const toast = useToast();
  const { upsertSession } = useSessionSync();
  const [searchQuery, setSearchQuery] = useState('');
  // A listed catalogue is a convenience, never the whole truth: Claude Code takes
  // a full model name as well as the aliases it documents, so the typed id stays
  // reachable even when a list exists.
  const [showFreeText, setShowFreeText] = useState(false);

  const gate = availability(adapter, 'selectModel');
  const blocked = !gate.available;
  const listable = adapter?.models.listable ?? false;

  const action = useAction();
  const [freeText, setFreeText] = useStaged(session.model ?? '');
  const busy = blocked || action.pending;

  const current = session.model ?? null;
  const reported = session.activeModel ?? null;
  const hasChoices = models !== undefined && models.length > 0;
  const freeTextValue = freeText.trim();
  const canApplyFreeText = freeTextValue !== '' && freeTextValue !== (current ?? '');

  const apply = (value: string | null): void => {
    action.run(async () => {
      const updated = await client.setModel(session.id, { model: value });
      upsertSession(updated);
      onApplied?.();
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
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-xs font-medium text-foreground">AI model for next message</span>
        {listable ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Refresh models"
            disabled={listing}
            onClick={onRefresh}
            className="h-6 gap-1 px-2 text-ui-2xs text-muted-foreground hover:text-foreground"
          >
            <ArrowsClockwise size={12} className={listing ? 'animate-spin' : ''} aria-hidden="true" />
            <span>{listing ? 'Refreshing…' : 'Refresh'}</span>
          </Button>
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
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && canApplyFreeText) apply(freeTextValue);
            }}
            className="flex items-center gap-1.5"
          >
            <Input
              aria-label="Model id"
              value={freeText}
              placeholder={hasChoices ? 'or a full model name' : 'model id'}
              enterKeyHint="done"
              onChange={(event) => setFreeText(event.target.value)}
              disabled={busy || listing}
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
          <p className="text-ui-xs text-muted-foreground">
            {hasChoices
              ? 'Enter any model id the CLI accepts.'
              : listable
                ? 'No models listed — enter an id accepted by the CLI.'
                : 'This harness does not list models — enter an id accepted by its CLI.'}
          </p>
        </div>
      )}

      <RefusalNotice refusal={action.refusal ?? listRefusal} />
    </div>
  );
}

/**
 * The model pill in the composer toolbar: the current model, always visible,
 * opening the picker popover. Choosing the model for the next message is a
 * per-turn decision, so it lives in the toolbar itself — never behind the
 * session-details gear, which only displays what this session is.
 */
export function ModelChip({
  client,
  session,
  adapter,
  compactMerged = false,
}: ControlProps<Pick<SessionApi, 'setModel' | 'setEffort'> & Pick<AdapterApi, 'adapterModels'>> & {
  readonly compactMerged?: boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const gate = availability(adapter, 'selectModel');
  const blocked = !gate.available;
  const listable = adapter?.models.listable ?? false;

  // The catalogue is also the source of the harness's default model, so it is
  // loaded on mount rather than only when the popover opens: the pill names
  // the default from the first paint instead of falling back to a phrase.
  const { models, listing, listRefusal, refresh } = useModelsList(client, session.adapterId, listable);

  const defaultModel = models?.find((model) => model.default) ?? models?.[0];
  const displayLabel = liveModelLabel(
    session,
    defaultModel === undefined ? undefined : (defaultModel.name ?? defaultModel.id),
  );
  const effortLevels = effortLevelsOf(session, adapter);
  const hasEffort = effortLevels.length > 0;
  const effortLabel = liveEffortLabel(session);
  const modelAndEffort =
    hasEffort && effortLabel.trim() !== '' ? `${displayLabel} · ${effortLabel}` : displayLabel;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        variant="ghost"
        size="xs"
        shape="pill"
        data-ui="composer-model-trigger"
        aria-label={`Model: ${modelAndEffort}`}
        title={blocked && gate.reason !== null ? gate.reason : `Model: ${modelAndEffort}`}
        className={cn(
          'h-7 min-w-0 max-w-full shrink px-2 text-ui-xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:h-9 @[420px]/thread:max-w-44 @[480px]/thread:inline-flex @[480px]/thread:max-w-52 @[480px]/thread:flex-none',
          'flex-1 @[480px]/thread:flex-none',
          blocked ? 'opacity-70' : '',
        )}
      >
        <HarnessGlyph adapterId={session.adapterId} size={13} className="shrink-0 text-muted-foreground/80" />
        <span className="min-w-0 truncate text-foreground">{displayModelName(displayLabel)}</span>
        {hasEffort ? (
          <>
            <span aria-hidden="true" className="shrink-0 text-subtle-foreground @[480px]/thread:hidden">
              ·
            </span>
            <span className="shrink-0 truncate text-ui-2xs font-normal text-muted-foreground @[480px]/thread:hidden">
              {effortLabel}
            </span>
          </>
        ) : null}
        <CaretDown size={11} className="shrink-0 opacity-70" aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent
        side="top"
        align="start"
        data-ui="composer-model-panel"
        className="w-[min(18rem,calc(100vw-16px))] p-3"
      >
        <ModelPickerBody
          client={client}
          session={session}
          adapter={adapter}
          models={models}
          listing={listing}
          listRefusal={listRefusal}
          onRefresh={refresh}
          onApplied={() => setOpen(false)}
        />
        {hasEffort && compactMerged ? (
          <div data-ui="composer-model-effort" className="mt-3 border-t border-border/60 pt-2.5">
            <EffortPickerBody
              client={client}
              session={session}
              adapter={adapter}
              onApplied={() => setOpen(false)}
            />
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

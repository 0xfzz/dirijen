import type { Model } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { Button, defineSurface, IconButton, Input, LoadingState } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { useState } from 'react';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { ModelSearchList } from './model-picker.tsx';
import { type Refusal, RefusalNotice } from './refusal.tsx';

export interface ModelPickerBodyProps extends ControlProps<Pick<SessionApi, 'setModel'>> {
  /** The catalogue, loaded by the composer picker so its trigger can name the harness default. */
  models: readonly Model[] | undefined;
  listing: boolean;
  listRefusal: Refusal | null;
  onRefresh: () => void;
  onApplied?: (() => void) | undefined;
  /** Touch sheet: the list fills the page. */
  compact?: boolean | undefined;
}

const ModelPickerBody = defineSurface('session.modelPicker', ModelPickerBodyView);

/**
 * The model-selector body inside the composer model picker: one code path for
 * picking models. Presentational — the catalogue list is owned by the picker
 * (it also feeds the trigger's label), so opening it never refetches what the
 * toolbar already knows.
 */
function ModelPickerBodyView({
  client,
  session,
  adapter,
  models,
  listing,
  listRefusal,
  onRefresh,
  onApplied,
  compact = false,
}: ModelPickerBodyProps) {
  const { upsertSession } = useSessionSync();
  const [searchQuery, setSearchQuery] = useState('');
  // A listed catalogue is a convenience, never the whole truth: some harnesses
  // accept a full model name as well as documented aliases, so the typed id stays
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
  // A catalogue is on screen (not still loading, not switched to a typed id).
  const searchable = !blocked && hasChoices && !showFreeText;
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
      return msg;
    });
  };

  return (
    <div className={compact ? 'flex min-h-0 flex-1 flex-col gap-2.5' : 'space-y-2.5'}>
      {searchable || !listable ? null : (
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui-xs font-medium text-foreground">AI model for next message</span>
          {listable ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Refresh models"
              loading={listing}
              onClick={onRefresh}
              className="h-6 gap-1 px-2 text-ui-xs text-muted-foreground coarse:h-11 hover:text-foreground"
            >
              <ArrowsClockwise size={12} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          ) : null}
        </div>
      )}

      {/* In the composer's tab the pill already names an unchosen model. */}
      {reported !== null && reported !== current && (!compact || current !== null) ? (
        <div className={cn('text-ui-xs text-muted-foreground', compact && 'px-2.5')}>
          Active: <span className="type-identifier text-foreground">{reported}</span>
        </div>
      ) : null}

      {blocked ? (
        <DisabledReason reason={gate.reason} />
      ) : listing && models === undefined ? (
        <LoadingState size="list" role="status" label="Loading models…" />
      ) : searchable ? (
        <ModelSearchList
          {...(listable
            ? {
                searchAction: (
                  <IconButton label="Refresh models" loading={listing} onClick={onRefresh}>
                    <ArrowsClockwise size={14} aria-hidden="true" />
                  </IconButton>
                ),
              }
            : {})}
          models={models}
          value={current}
          query={searchQuery}
          onQueryChange={setSearchQuery}
          onSelect={apply}
          disabled={busy}
          allowDirectCustom
          autoFocusSearch
          fill={compact}
          maxListClassName="max-h-48"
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
            <Button type="submit" size="sm" loading={busy} disabled={!canApplyFreeText}>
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
          <p className="type-caption text-muted-foreground">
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

/** The composer's model selector; plugins replace or wrap it as `composer.modelChip`. */
export const ComposerModel = defineSurface('composer.modelChip', ModelPickerBody);

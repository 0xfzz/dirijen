import { useEffect, useState } from 'react';
import type { Model } from '../../../shared/api.ts';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select } from '@/components/ui/select.tsx';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { NoteLine, RefusalNotice, refusalOf, type Refusal } from './refusal.tsx';

/**
 * The model this session's FUTURE turns will run on.
 *
 * `null` is a real value on the wire — "back to the harness default" — so the
 * empty option is not "unset"; it is a choice that clears `session.model`.
 *
 * The list comes from `client.adapterModels(id)` and is re-listed on demand with
 * `{ refresh: true }`. An empty list means "unknown, not none" (core's own
 * wording), so the control falls back to a free-text id instead of claiming the
 * harness has no models.
 *
 * When the harness declares `selectModel: false` the field is still rendered,
 * disabled, with that declaration as the reason — a missing control would leave
 * the user guessing.
 */
export function ModelControl({ client, session, adapter }: ControlProps) {
  const gate = availability(adapter, 'selectModel');
  const blocked = !gate.available;
  const listable = adapter?.models.listable ?? false;

  const [models, setModels] = useState<Model[] | undefined>(undefined);
  const [listing, setListing] = useState(false);
  const [listRefusal, setListRefusal] = useState<Refusal | null>(null);
  // Once the user asks for a fresh list, every later load re-lists too: that is
  // the honest reading of "refresh", and the route takes the flag directly.
  const [nonce, setNonce] = useState(0);

  const action = useAction();
  const [staged, setStaged] = useStaged(session.model ?? '');
  const [freeText, setFreeText] = useStaged('');
  const busy = blocked || action.pending;

  useEffect(() => {
    if (!listable) {
      setModels(undefined);
      return;
    }

    let live = true;
    setListing(true);
    void client
      .adapterModels(session.adapterId, { refresh: nonce > 0 })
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
  }, [client, listable, session.adapterId, nonce]);

  const apply = (value: string | null): void => {
    action.run(async () => {
      const updated = await client.setModel(session.id, { model: value });
      if (value === null) {
        return updated.activeModel === undefined
          ? 'Model reset to the harness default.'
          : `Model reset to the harness default (it last reported ${updated.activeModel}).`;
      }
      return `Model set to ${value} for future turns.`;
    });
  };

  const current = session.model ?? null;
  const reported = session.activeModel ?? null;
  const freeTextValue = freeText.trim();
  const canApplyFreeText = freeTextValue !== '' && freeTextValue !== (current ?? '');
  const hasChoices = models !== undefined && models.length > 0;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-sm font-medium text-foreground">Model</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Re-list the harness's models"
          title={
            listable
              ? 'Re-list models from the harness'
              : 'This harness does not list its models, so there is nothing to refresh'
          }
          disabled={!listable || listing}
          onClick={() => setNonce((value) => value + 1)}
        >
          <ArrowsClockwise size={14} aria-hidden="true" />
        </Button>
      </div>

      <div className="text-ui-2xs text-muted-foreground">
        Selected: <span className="font-mono text-foreground">{current ?? 'harness default'}</span>
        {reported === null ? null : (
          <>
            {' · harness reports '}
            <span className="font-mono text-foreground">{reported}</span>
          </>
        )}
      </div>

      {hasChoices ? (
        <div className="flex items-end gap-2">
          <Select
            aria-label="Model for future turns"
            value={staged}
            onChange={(event) => setStaged(event.target.value)}
            disabled={busy}
          >
            <option value="">Harness default</option>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name === undefined ? model.id : `${model.name} (${model.id})`}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            onClick={() => apply(staged === '' ? null : staged)}
            disabled={busy || staged === (current ?? '')}
          >
            Apply
          </Button>
        </div>
      ) : (
        <div className="flex items-end gap-2">
          <Input
            aria-label="Model id"
            value={freeText}
            placeholder="model id"
            onChange={(event) => setFreeText(event.target.value)}
            disabled={busy || listing}
          />
          <Button
            type="button"
            onClick={() => apply(freeTextValue)}
            disabled={busy || !canApplyFreeText}
          >
            Apply
          </Button>
        </div>
      )}

      {hasChoices ? null : (
        <p className="text-ui-2xs text-muted-foreground">
          {listable
            ? `${adapter?.name ?? 'This harness'} listed no models — an empty list means "unknown", not "none". Type an id its CLI accepts.`
            : 'This harness cannot list its models, so there is nothing to pick from. Type an id its CLI accepts.'}
        </p>
      )}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => apply(null)}
        disabled={busy || session.model === undefined}
      >
        Use harness default
      </Button>

      <DisabledReason reason={gate.reason} />
      <RefusalNotice refusal={action.refusal ?? listRefusal} />
      <NoteLine note={action.note} />
    </div>
  );
}
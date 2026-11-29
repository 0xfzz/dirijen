import { Input } from '@/components/ui/input.tsx';
import { Select } from '@/components/ui/select.tsx';
import { Button } from '@/components/ui/button.tsx';
import { useAction, useStaged } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { NoteLine, RefusalNotice } from './refusal.tsx';

/**
 * The autonomy mode for FUTURE turns (`sessions.setMode`), gated by
 * `capabilities.modes`.
 *
 * The vocabulary is never invented: the modes the HARNESS reported
 * (`session.availableModes`, learned at session setup) win over the adapter's
 * declaration, because the agent's own ids are the ones it accepts. When neither
 * exists the field falls back to free text — an empty list reads as "unknown",
 * and core refuses a value it does not know with its own hint.
 *
 * `null` clears the preference back to the harness default, which is a real
 * value on the wire, not "unset".
 */
export function ModeControl({ client, session, adapter }: ControlProps) {
  const gate = availability(adapter, 'modes');
  const blocked = !gate.available;
  const learned = session.availableModes;
  const modes = learned.length > 0 ? learned : (adapter?.permissions.modes ?? []);

  const action = useAction();
  const [staged, setStaged] = useStaged(session.permissionMode ?? '');
  const [freeText, setFreeText] = useStaged('');
  const busy = blocked || action.pending;

  const apply = (value: string | null): void => {
    action.run(async () => {
      await client.setMode(session.id, { permissionMode: value });
      return value === null
        ? 'Mode reset to the harness default for future turns.'
        : `Mode set to ${value} for future turns (a running turn keeps the mode it started with).`;
    });
  };

  const current = session.permissionMode ?? null;
  const freeTextValue = freeText.trim();
  const canApplyFreeText = freeTextValue !== '' && freeTextValue !== (current ?? '');
  const hasChoices = modes.length > 0;

  return (
    <div className="space-y-1.5">
      <span className="text-ui-sm font-medium text-foreground">Permission mode</span>

      <div className="text-ui-2xs text-muted-foreground">
        Selected: <span className="font-mono text-foreground">{current ?? 'harness default'}</span>
        {session.modeCurrent === undefined ? null : (
          <>
            {' · harness reports '}
            <span className="font-mono text-foreground">{session.modeCurrent}</span>
          </>
        )}
      </div>

      {hasChoices ? (
        <div className="flex items-end gap-2">
          <Select
            aria-label="Permission mode for future turns"
            value={staged}
            onChange={(event) => setStaged(event.target.value)}
            disabled={busy}
          >
            <option value="">Harness default</option>
            {modes.map((mode) => (
              <option key={mode.id} value={mode.id} title={mode.detail ?? undefined}>
                {mode.name} ({mode.id})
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
        <>
          <div className="flex items-end gap-2">
            <Input
              aria-label="Permission mode id"
              value={freeText}
              placeholder="mode id"
              onChange={(event) => setFreeText(event.target.value)}
              disabled={busy}
            />
            <Button
              type="button"
              onClick={() => apply(freeTextValue)}
              disabled={busy || !canApplyFreeText}
            >
              Apply
            </Button>
          </div>
          <p className="text-ui-2xs text-muted-foreground">
            {`Neither the session nor ${adapter?.name ?? 'the harness'} lists any modes, so this is free text: core sends it and the harness decides. A mode it does not offer is refused with its own hint.`}
          </p>
        </>
      )}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => apply(null)}
        disabled={busy || session.permissionMode === undefined}
      >
        Use harness default
      </Button>

      <DisabledReason reason={gate.reason} />
      <RefusalNotice refusal={action.refusal} />
      <NoteLine note={action.note} />
    </div>
  );
}
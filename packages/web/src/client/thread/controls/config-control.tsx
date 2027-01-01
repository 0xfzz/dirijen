import type { Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { Button, defineSurface, Input, Label, Select, SelectItem, Switch } from '@dirijen/web-sdk/ui';
import { useId } from 'react';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { useAction, useStaged } from './action.ts';
import { availability, firstReason, idleAvailability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { NoteLine, RefusalNotice } from './refusal.tsx';

/** Core's `ConfigOption`, recovered from the session that advertises it. */
type ConfigOption = NonNullable<Session['configOptions']>[number];

interface RowProps {
  client: Pick<SessionApi, 'setConfig'>;
  session: Session;
  option: ConfigOption;
  /** Set when the whole section is unavailable; the row still renders, greyed. */
  blocked: boolean;
  blockReason: string | null;
}

function ConfigOptionRow({ client, session, option, blocked, blockReason }: RowProps) {
  const { upsertSession } = useSessionSync();
  const action = useAction();
  const controlId = useId();
  const [staged, setStaged] = useStaged(typeof option.current === 'boolean' ? '' : option.current);
  const [text, setText] = useStaged(typeof option.current === 'boolean' ? '' : option.current);
  const busy = action.pending || blocked;

  const apply = (value: string | boolean): void => {
    action.run(async () => {
      const updated = await client.setConfig(session.id, { optionId: option.id, value });
      upsertSession(updated);
      return `${option.name} set to ${String(value)}.`;
    });
  };

  return (
    <div className="space-y-1" title={blockReason ?? undefined}>
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={controlId} className="min-w-0 truncate text-ui-sm font-normal text-foreground">
          {option.name}
        </Label>
        <span className="shrink-0 type-identifier text-muted-foreground">
          {option.category ?? option.type}
        </span>
      </div>

      {option.type === 'boolean' ? (
        <div className="flex items-center gap-2">
          <Switch
            id={controlId}
            checked={option.current === true}
            onCheckedChange={(next) => apply(next)}
            disabled={busy}
            aria-label={`${option.name} (${option.id})`}
          />
          <span className="text-ui-xs text-muted-foreground">
            {option.current === true ? 'On' : 'Off'} for future turns
          </span>
        </div>
      ) : option.type === 'select' ? (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && staged !== option.current) apply(staged);
          }}
          className="flex items-center gap-2"
        >
          <Select
            id={controlId}
            aria-label={`${option.name} (${option.id})`}
            value={staged}
            onValueChange={setStaged}
            disabled={busy}
          >
            {(option.choices ?? []).map((choice) => (
              <SelectItem
                key={choice.value}
                value={choice.value}
                title={choice.detail ?? undefined}
                description={choice.detail}
              >
                {choice.name} ({choice.value})
              </SelectItem>
            ))}
          </Select>
          <Button type="submit" loading={busy} disabled={staged === option.current}>
            Apply
          </Button>
        </form>
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && text !== option.current) apply(text);
          }}
          className="flex items-center gap-2"
        >
          <Input
            id={controlId}
            aria-label={`${option.name} (${option.id})`}
            value={text}
            enterKeyHint="done"
            onChange={(event) => setText(event.target.value)}
            disabled={busy}
          />
          <Button type="submit" loading={busy} disabled={text === option.current}>
            Apply
          </Button>
        </form>
      )}

      <RefusalNotice refusal={action.refusal} />
      <NoteLine note={action.note} />
    </div>
  );
}

export const ConfigControl = defineSurface('session.config', ConfigControlView);

/**
 * The configuration options the harness advertised (`session.configOptions`).
 *
 * Gated by `capabilities.config` (core's `requireDeclared`: an omitted flag is
 * "not promised") and by an idle session — a change lands on the next turn.
 * Options arrive with the session's first handshake, so an empty list is
 * explained rather than shown as an empty box.
 */
function ConfigControlView({ client, session, adapter }: ControlProps<Pick<SessionApi, 'setConfig'>>) {
  const gate = availability(adapter, 'config');
  const idle = idleAvailability(session.state);
  const blockReason = firstReason(gate, idle);
  const options = session.configOptions ?? [];

  return (
    <div className="space-y-2">
      <span className="text-ui-sm font-medium text-foreground">Harness configuration</span>

      {blockReason !== null ? <DisabledReason reason={blockReason} /> : null}

      {options.length === 0 ? (
        blockReason === null ? (
          <p className="type-caption text-muted-foreground">
            This harness has not advertised any configuration options yet. They arrive with its first turn.
          </p>
        ) : null
      ) : (
        <div className="space-y-3">
          {options.map((option) => (
            <ConfigOptionRow
              key={option.id}
              client={client}
              session={session}
              option={option}
              blocked={blockReason !== null}
              blockReason={blockReason}
            />
          ))}
        </div>
      )}
    </div>
  );
}

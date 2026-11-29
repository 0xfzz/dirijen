import { ListChecks } from '@phosphor-icons/react';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';

/**
 * The harness's command catalogue.
 *
 * Gated by `capabilities.commands`, which describes whether such a catalogue can
 * EVER arrive — the concrete list lives on the session (a REPLACEMENT list that
 * changes mid-session), so it is read from `session.commands` and never from the
 * adapter. When the harness has not declared the capability the catalogue is
 * still shown if the session somehow has one: data we were sent is not hidden.
 *
 * A command is not a second kind of turn: the client types `/name` into the
 * composer and the agent decides what it means.
 */
export function CommandsList({ session, adapter }: ControlProps) {
  const gate = availability(adapter, 'commands');
  const commands = session.commands;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-sm font-medium text-foreground">Commands</span>
        <span className="font-mono text-ui-2xs text-muted-foreground">{commands.length}</span>
      </div>

      {gate.available ? null : <DisabledReason reason={gate.reason} />}

      {commands.length === 0 ? (
        gate.available ? (
          <p className="flex items-start gap-1.5 text-ui-2xs text-muted-foreground">
            <ListChecks size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>The harness has not advertised any commands yet. They arrive with its first turn.</span>
          </p>
        ) : null
      ) : (
        <ul className="space-y-1">
          {commands.map((command) => (
            <li key={command.name} className="min-w-0">
              <span className="font-mono text-ui-sm text-foreground">/{command.name}</span>
              {command.description === '' ? null : (
                <span className="text-ui-2xs text-muted-foreground"> — {command.description}</span>
              )}
              {command.input?.hint === undefined ? null : (
                <span className="text-ui-2xs text-muted-foreground"> (takes {command.input.hint})</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

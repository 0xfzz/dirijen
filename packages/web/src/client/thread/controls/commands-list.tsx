import { ListChecks } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';

/**
 * The harness's command catalogue (`/name` commands typed in the composer).
 */
export function CommandsList({ session, adapter }: ControlProps) {
  const gate = availability(adapter, 'commands');
  const commands = session.commands;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
          Commands
        </span>
        <Badge variant="secondary" size="sm" className="font-mono">
          {commands.length}
        </Badge>
      </div>

      {gate.available ? null : <DisabledReason reason={gate.reason} />}

      {commands.length === 0 ? (
        gate.available ? (
          <p className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
            <ListChecks size={13} aria-hidden="true" className="shrink-0" />
            <span>None advertised yet.</span>
          </p>
        ) : null
      ) : (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/80 bg-background/50">
          {commands.map((command) => (
            <li key={command.name} className="min-w-0 px-3 py-2">
              <div className="flex items-baseline gap-1.5">
                <span className="font-mono text-ui-xs font-medium text-foreground">/{command.name}</span>
                {command.input?.hint === undefined ? null : (
                  <span className="truncate font-mono text-ui-2xs text-muted-foreground">
                    {command.input.hint}
                  </span>
                )}
              </div>
              {command.description === '' ? null : (
                <p className="mt-0.5 text-ui-2xs text-muted-foreground">{command.description}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

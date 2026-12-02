import { useMemo, useState } from 'react';
import { CopyButton } from '@/components/copy-button.tsx';
import { SearchInput } from '@/components/search-input.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';

/**
 * The harness's command catalogue (`/name` commands typed in the composer),
 * with quick search and click-to-copy.
 */
export function CommandsList({ session, adapter }: Pick<ControlProps<unknown>, 'session' | 'adapter'>) {
  const gate = availability(adapter, 'commands');
  const commands = session.commands;
  const [filter, setFilter] = useState('');

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (q === '') return commands;
    return commands.filter(
      (cmd) => cmd.name.toLowerCase().includes(q) || cmd.description.toLowerCase().includes(q),
    );
  }, [commands, filter]);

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

      {commands.length > 6 ? (
        <SearchInput
          value={filter}
          onValueChange={setFilter}
          placeholder="Filter commands…"
          aria-label="Filter commands"
          clearLabel="Clear command filter"
          className="h-7 text-ui-xs"
        />
      ) : null}

      {commands.length === 0 ? (
        gate.available ? (
          <p className="text-ui-xs text-muted-foreground">None advertised yet.</p>
        ) : null
      ) : visible.length === 0 ? (
        <p className="text-ui-xs text-muted-foreground">No matching commands.</p>
      ) : (
        <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/80 bg-background/50">
          {visible.map((command) => (
            <li key={command.name} className="group min-w-0 px-3 py-2">
              <div className="flex items-baseline justify-between gap-1.5">
                <div className="flex min-w-0 items-baseline gap-1.5">
                  <span className="font-mono text-ui-xs font-medium text-foreground">/{command.name}</span>
                  {command.input?.hint === undefined ? null : (
                    <span className="truncate font-mono text-ui-2xs text-muted-foreground">
                      {command.input.hint}
                    </span>
                  )}
                </div>
                <CopyButton
                  text={`/${command.name}`}
                  label={`Copy /${command.name}`}
                  className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                />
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

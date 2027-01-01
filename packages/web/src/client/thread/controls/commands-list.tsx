import { Badge, CopyButton, defineSurface, EmptyState, ListFrame, SearchInput } from '@dirijen/web-sdk/ui';
import { useMemo, useState } from 'react';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';

export const CommandsList = defineSurface('session.commands', CommandsListView);

/**
 * The harness's command catalogue (`/name` commands typed in the composer),
 * with quick search and click-to-copy.
 */
function CommandsListView({
  session,
  adapter,
  bare = false,
}: Pick<ControlProps<unknown>, 'session' | 'adapter'> & {
  /** Phone: the surrounding row names the list, and each command is one line. */
  readonly bare?: boolean;
}) {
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
      {bare ? null : (
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui-xs font-medium text-muted-foreground">Commands</span>
          <Badge variant="secondary" size="sm" mono>
            {commands.length}
          </Badge>
        </div>
      )}

      {gate.available ? null : <DisabledReason reason={gate.reason} />}

      {commands.length > 6 ? (
        <SearchInput
          value={filter}
          onValueChange={setFilter}
          placeholder="Filter commands…"
          aria-label="Filter commands"
          clearLabel="Clear command filter"
          className="h-7 compact:text-ui-xs touch-or-compact:h-8"
        />
      ) : null}

      {commands.length === 0 ? (
        gate.available ? (
          <EmptyState variant="list" title="None advertised yet." />
        ) : null
      ) : visible.length === 0 ? (
        <EmptyState variant="list" title="No matching commands." />
      ) : bare ? (
        <ul>
          {visible.map((command) => (
            <li key={command.name} className="flex min-h-11 min-w-0 items-center gap-2">
              <span className="max-w-1/2 shrink-0 truncate type-identifier text-foreground">
                /{command.name}
              </span>
              <span className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
                {command.description}
              </span>
              <CopyButton text={`/${command.name}`} label={`Copy /${command.name}`} className="shrink-0" />
            </li>
          ))}
        </ul>
      ) : (
        <ListFrame as="ul" maxHeight="lg" className="bg-background/50">
          {visible.map((command) => (
            <li key={command.name} className="group min-w-0 px-3 py-2">
              <div className="flex items-baseline justify-between gap-1.5">
                <div className="flex min-w-0 items-baseline gap-1.5">
                  <span className="min-w-0 truncate type-identifier text-foreground">/{command.name}</span>
                  {command.input?.hint === undefined ? null : (
                    <span className="truncate type-identifier text-muted-foreground">
                      {command.input.hint}
                    </span>
                  )}
                </div>
                <CopyButton
                  text={`/${command.name}`}
                  label={`Copy /${command.name}`}
                  className="shrink-0 opacity-45 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                />
              </div>
              {command.description === '' ? null : (
                <p className="mt-0.5 break-words type-caption text-muted-foreground">{command.description}</p>
              )}
            </li>
          ))}
        </ListFrame>
      )}
    </div>
  );
}

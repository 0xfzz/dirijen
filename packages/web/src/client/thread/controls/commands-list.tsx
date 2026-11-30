import { Check, Copy, ListChecks, MagnifyingGlass } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Input } from '@/components/ui/input.tsx';
import { copyToClipboard } from '../../lib/format.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';

/**
 * The harness's command catalogue (`/name` commands typed in the composer),
 * with quick search and click-to-copy.
 */
export function CommandsList({ session, adapter }: ControlProps) {
  const gate = availability(adapter, 'commands');
  const commands = session.commands;
  const [filter, setFilter] = useState('');
  const [copiedName, setCopiedName] = useState<string | null>(null);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (q === '') return commands;
    return commands.filter(
      (cmd) => cmd.name.toLowerCase().includes(q) || cmd.description.toLowerCase().includes(q),
    );
  }, [commands, filter]);

  const copyCommand = (name: string): void => {
    void copyToClipboard(`/${name}`).then((ok) => {
      if (!ok) return;
      setCopiedName(name);
      setTimeout(() => setCopiedName((cur) => (cur === name ? null : cur)), 1500);
    });
  };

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
        <div className="relative">
          <MagnifyingGlass
            size={12}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter commands…"
            aria-label="Filter commands"
            className="h-7 pl-7 text-ui-xs"
          />
        </div>
      ) : null}

      {commands.length === 0 ? (
        gate.available ? (
          <p className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
            <ListChecks size={13} aria-hidden="true" className="shrink-0" />
            <span>None advertised yet.</span>
          </p>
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
                <button
                  type="button"
                  aria-label={`Copy /${command.name}`}
                  onClick={() => copyCommand(command.name)}
                  className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 hover:bg-accent hover:text-foreground"
                >
                  {copiedName === command.name ? (
                    <Check size={12} aria-hidden="true" className="text-status-success" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                </button>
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

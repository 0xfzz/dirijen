import type { Session } from '@dirijen/web-sdk';
import { useMemo } from 'react';
import { formatChordForPlatform } from '../lib/keyboard-chord.ts';
import { IS_APPLE_PLATFORM, modKeyLabel } from '../lib/platform.ts';
import { sessionTitle } from '../sidebar/session-title.ts';
import { CommandPalette, type CommandPaletteItem, type CommandPaletteProps } from './command-palette.tsx';
import { commandPresentation, pinnedCommandRank } from './command-presentation.ts';

export interface PaletteCommandDefinition {
  readonly id: string;
  readonly title: string;
  readonly category?: string | undefined;
}

/** The slice of the client command bus the palette reads and runs. */
export interface PaletteCommandSource {
  list(): readonly PaletteCommandDefinition[];
  execute(commandId: string): unknown;
}

export interface CommandPaletteHostProps extends Omit<CommandPaletteProps, 'items'> {
  readonly commands: PaletteCommandSource;
  readonly sessions: readonly Session[];
  readonly onSelectSession: (sessionId: string) => void;
}

/**
 * Builds palette rows from the live command registry and session list. Lives in
 * the lazy palette chunk so the eager shell only passes its sources through.
 */
export function CommandPaletteHost({
  open,
  commands,
  sessions,
  onSelectSession,
  ...props
}: CommandPaletteHostProps) {
  const items = useMemo<readonly CommandPaletteItem[]>(() => {
    if (!open) return [];
    const hiddenCommandIds = new Set([
      'palette.open',
      'pane.focusSlot',
      'inspector.openPanel',
      'inspector.close',
    ]);
    const rows: CommandPaletteItem[] = commands
      .list()
      .filter((cmd) => !hiddenCommandIds.has(cmd.id))
      .toSorted((a, b) => pinnedCommandRank(a.id) - pinnedCommandRank(b.id))
      .map((cmd) => {
        const presentation = commandPresentation(cmd.id);
        const Icon = presentation.icon;
        return {
          id: `cmd:${cmd.id}`,
          label: cmd.title,
          category: cmd.category ?? 'Command',
          icon: Icon !== undefined ? <Icon size={16} aria-hidden="true" /> : undefined,
          shortcut:
            presentation.chord !== undefined
              ? formatChordForPlatform(presentation.chord, IS_APPLE_PLATFORM, modKeyLabel())
              : undefined,
          onSelect: () => {
            void commands.execute(cmd.id);
          },
        };
      });
    for (const candidate of sessions) {
      rows.push({
        id: `session:${candidate.id}`,
        label: sessionTitle(candidate, []),
        category: 'Session',
        description: candidate.cwd,
        onSelect: () => onSelectSession(candidate.id),
      });
    }
    return rows;
  }, [commands, onSelectSession, open, sessions]);

  return <CommandPalette {...props} open={open} items={items} />;
}

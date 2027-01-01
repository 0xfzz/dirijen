/**
 * Palette presentation for registered commands: an icon and the chord that runs
 * the command. Commands without an entry render as plain text rows.
 */
import type { Icon } from '@phosphor-icons/react';
import {
  ArrowBendDownRight,
  GearSix,
  MagnifyingGlass,
  Palette,
  Plus,
  PuzzlePiece,
  SidebarSimple,
  SquaresFour,
} from '@phosphor-icons/react';
import { CHAT_DETAILS_CHORD, THEME_TOGGLE_CHORD } from '../shell/shell-chords.ts';

export interface CommandPresentation {
  readonly icon?: Icon | undefined;
  /** Registry chord (`mod+shift+l`); formatted for the platform before display. */
  readonly chord?: string | undefined;
  /** Sort key for the palette's leading rows; unpinned commands keep registry order. */
  readonly pinnedOrder?: number | undefined;
}

// Chords for `palette.open`, `sidebar.toggle` and `settings.open` mirror the
// bindings in `hooks/use-shell-effects.ts`.
const PRESENTATION: Readonly<Record<string, CommandPresentation>> = {
  'chat.new': { icon: Plus, pinnedOrder: 1 },
  'details.toggle': { icon: SidebarSimple, chord: CHAT_DETAILS_CHORD, pinnedOrder: 2 },
  'theme.toggle': { icon: Palette, chord: THEME_TOGGLE_CHORD, pinnedOrder: 3 },
  'settings.open': { icon: GearSix, chord: 'mod+,', pinnedOrder: 4 },
  'sidebar.toggle': { icon: SidebarSimple, chord: 'mod+b' },
  'sidebar.focusSearch': { icon: MagnifyingGlass, chord: 'mod+shift+f' },
  'nav.openGallery': { icon: SquaresFour },
  'nav.openPlugins': { icon: PuzzlePiece },
  // Same glyph as the inbox button that runs it.
  'attention.jumpNext': { icon: ArrowBendDownRight },
};

export function commandPresentation(commandId: string): CommandPresentation {
  return PRESENTATION[commandId] ?? {};
}

/** Stable sort: pinned commands first in their pinned order, then everything else as registered. */
export function pinnedCommandRank(commandId: string): number {
  return commandPresentation(commandId).pinnedOrder ?? Number.POSITIVE_INFINITY;
}

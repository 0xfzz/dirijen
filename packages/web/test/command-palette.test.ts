import { describe, expect, test } from 'bun:test';
import {
  type CommandPaletteItem,
  filterCommandPaletteItems,
} from '../src/client/command-palette/command-palette.tsx';

const SAMPLE_ITEMS: readonly CommandPaletteItem[] = [
  {
    id: 'settings.open',
    label: 'Open settings',
    category: 'Preferences',
    shortcut: '⌘,',
    onSelect: () => {},
  },
  {
    id: 'sidebar.toggle',
    label: 'Toggle sidebar',
    category: 'Navigation',
    description: 'Show or hide the sessions list',
    keywords: ['drawer', 'panel'],
    onSelect: () => {},
  },
  {
    id: 'plugins.open',
    label: 'Manage plugins',
    category: 'Preferences',
    onSelect: () => {},
  },
];

describe('filterCommandPaletteItems', () => {
  test('returns all items for empty or whitespace query', () => {
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, '')).toEqual(SAMPLE_ITEMS);
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, '   ')).toEqual(SAMPLE_ITEMS);
  });

  test('matches label, category, description, and keywords case-insensitively', () => {
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, 'SETTINGS').map((item) => item.id)).toEqual([
      'settings.open',
    ]);
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, 'preferences').map((item) => item.id)).toEqual([
      'settings.open',
      'plugins.open',
    ]);
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, 'drawer').map((item) => item.id)).toEqual([
      'sidebar.toggle',
    ]);
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, 'sessions list').map((item) => item.id)).toEqual([
      'sidebar.toggle',
    ]);
  });

  test('returns empty list when nothing matches', () => {
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, 'nonexistent-command')).toEqual([]);
  });
});

/**
 * Pure settings-section catalog and active-section fallback resolution.
 *
 * Extracted from `settings/sections.tsx` and `settings/settings-dialog.tsx` so
 * built-in section ordering/uniqueness and the dialog's missing-section fallback
 * can be modeled without React/icon contributions.
 */
export const BUILTIN_SETTINGS_SECTIONS = [
  { id: 'general', order: 10, title: 'General', description: 'Workspace, gestures, and account.' },
  { id: 'appearance', order: 20, title: 'Appearance', description: 'Light/dark surfaces and themes.' },
  { id: 'harnesses', order: 30, title: 'Harnesses', description: 'Installed and bring-your-own harnesses.' },
  { id: 'tools', order: 35, title: 'Tools', description: 'Install skills and MCP servers across harnesses.' },
  {
    id: 'coordination-catalog',
    order: 38,
    title: 'Agent Catalog',
    description: 'Model-bound agent profiles and cost tiers.',
  },
  { id: 'policy', order: 40, title: 'Policy & Rules', description: 'Approvals and automated rules.' },
  {
    id: 'recall',
    order: 45,
    title: 'Recall',
    description: 'Context budget for explicitly mentioned sessions.',
  },
  { id: 'plugins', order: 50, title: 'Plugins', description: 'Installed workspace extensions.' },
  { id: 'shortcuts', order: 60, title: 'Shortcuts', description: 'Every registered keybinding.' },
] as const;

export type BuiltinSettingsSectionId = (typeof BUILTIN_SETTINGS_SECTIONS)[number]['id'];

export const BUILTIN_SETTINGS_SECTION_IDS: readonly BuiltinSettingsSectionId[] =
  BUILTIN_SETTINGS_SECTIONS.map((section) => section.id);

export interface SettingsSectionLike {
  readonly id: string;
}

/** Active section is kept when still present; otherwise the first section wins. */
export function settingsSectionSelected<T extends SettingsSectionLike>(
  sections: readonly T[],
  activeSection: string,
): T | undefined {
  return sections.find((entry) => entry.id === activeSection) ?? sections[0];
}

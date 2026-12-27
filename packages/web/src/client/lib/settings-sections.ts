/**
 * Pure settings-section catalog and active-section fallback resolution.
 *
 * Extracted from `settings/sections.tsx` and `settings/settings-dialog.tsx` so
 * built-in section ordering/uniqueness and the dialog's missing-section fallback
 * can be modeled without React/icon contributions.
 */
export const SETTINGS_SECTION_IDS = {
  general: 'general',
  appearance: 'appearance',
  harnesses: 'harnesses',
  coordinationCatalog: 'coordination-catalog',
  coordinationRecipes: 'coordination-recipes',
  policy: 'policy',
  recall: 'recall',
  plugins: 'plugins',
  shortcuts: 'shortcuts',
} as const;

/**
 * How the settings dialog frames a built-in section. `self` panels wrap their
 * own `<Overridable id="settings.<id>">` surface (the manager pages) because
 * they expose richer override props (`embedded`, `manager`) and the Plugins
 * manager is also rendered standalone; every other section is framed uniformly
 * by `SettingsSectionFrame` with `{ sectionId }` props only.
 */
export type SettingsSectionFrameMode = 'overridable' | 'self';

export interface BuiltinSettingsSection {
  readonly id: string;
  readonly order: number;
  readonly title: string;
  readonly description: string;
  readonly frame: SettingsSectionFrameMode;
}

export const BUILTIN_SETTINGS_SECTIONS = [
  {
    id: SETTINGS_SECTION_IDS.general,
    order: 10,
    title: 'General',
    description: 'Workspace, gestures, and account.',
    frame: 'overridable',
  },
  {
    id: SETTINGS_SECTION_IDS.appearance,
    order: 20,
    title: 'Appearance',
    description: 'Color, motion, and themes.',
    frame: 'overridable',
  },
  {
    id: SETTINGS_SECTION_IDS.harnesses,
    order: 30,
    title: 'Harnesses',
    description: 'Installed and bring-your-own harnesses.',
    frame: 'self',
  },
  {
    id: SETTINGS_SECTION_IDS.coordinationCatalog,
    order: 38,
    title: 'Agent Catalog',
    description: 'Model-bound agent profiles and cost tiers.',
    frame: 'overridable',
  },
  {
    id: SETTINGS_SECTION_IDS.coordinationRecipes,
    order: 39,
    title: 'Recipes',
    description: 'Custom coordination recipes and skill phases.',
    frame: 'overridable',
  },
  {
    id: SETTINGS_SECTION_IDS.policy,
    order: 40,
    title: 'Policy & Rules',
    description: 'Approvals and automated rules.',
    frame: 'overridable',
  },
  {
    id: SETTINGS_SECTION_IDS.recall,
    order: 45,
    title: 'Recall',
    description: 'Context budget for explicitly mentioned sessions.',
    frame: 'overridable',
  },
  {
    id: SETTINGS_SECTION_IDS.plugins,
    order: 50,
    title: 'Plugins',
    description: 'Installed workspace extensions.',
    frame: 'self',
  },
  {
    id: SETTINGS_SECTION_IDS.shortcuts,
    order: 60,
    title: 'Shortcuts',
    description: 'Every registered keybinding.',
    frame: 'overridable',
  },
] as const satisfies readonly BuiltinSettingsSection[];

export type BuiltinSettingsSectionId = (typeof SETTINGS_SECTION_IDS)[keyof typeof SETTINGS_SECTION_IDS];
/** Built-in ids plus arbitrary plugin-contributed section ids. */
export type SettingsSectionId = BuiltinSettingsSectionId | (string & {});

export const DEFAULT_SETTINGS_SECTION_ID: BuiltinSettingsSectionId = SETTINGS_SECTION_IDS.general;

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

/** Resolve frame metadata without leaving plugin sections to string comparisons. */
export function settingsSectionFrameMode(sectionId: string): SettingsSectionFrameMode {
  const builtin = BUILTIN_SETTINGS_SECTIONS.find((section) => section.id === sectionId);
  return builtin?.frame === 'self' ? 'self' : 'overridable';
}

import { settingsSectionExtensionPoint } from '@dirijen/web-sdk/client';
import {
  ClockCounterClockwise,
  CookingPot,
  Keyboard,
  Palette,
  PuzzlePiece,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  UsersThree,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { HarnessesManagerContent } from '../harnesses/harnesses-manager-page.tsx';
import {
  BUILTIN_SETTINGS_SECTIONS,
  type BuiltinSettingsSectionId,
  SETTINGS_SECTION_IDS,
} from '../lib/settings-sections.ts';
import { PluginsSettingsPane } from '../plugins/settings-plugins-pane.tsx';
import { CoordinationCatalogPane } from './coordination-catalog-pane.tsx';
import { CoordinationRecipesPane } from './coordination-recipes-pane.tsx';
import {
  AppearanceSettingsPane,
  GeneralSettingsPane,
  PolicySettingsPane,
  RecallSettingsPane,
  SettingsSectionFrame,
  ShortcutsSettingsPane,
} from './settings-panes.tsx';

export type { BuiltinSettingsSectionId } from '../lib/settings-sections.ts';
export {
  BUILTIN_SETTINGS_SECTION_IDS,
  DEFAULT_SETTINGS_SECTION_ID,
  SETTINGS_SECTION_IDS,
  settingsSectionFrameMode,
  settingsSectionSelected,
} from '../lib/settings-sections.ts';
export { openSettings } from './settings-navigation.ts';

interface SettingsSectionContent {
  readonly icon: ReactNode;
  readonly render: () => ReactNode;
}

const SECTION_CONTENT: Readonly<Record<BuiltinSettingsSectionId, SettingsSectionContent>> = {
  [SETTINGS_SECTION_IDS.general]: {
    icon: <SlidersHorizontal size={16} aria-hidden="true" />,
    render: () => <GeneralSettingsPane />,
  },
  [SETTINGS_SECTION_IDS.appearance]: {
    icon: <Palette size={16} aria-hidden="true" />,
    render: () => <AppearanceSettingsPane />,
  },
  [SETTINGS_SECTION_IDS.harnesses]: {
    icon: <Terminal size={16} aria-hidden="true" />,
    render: () => <HarnessesManagerContent embedded />,
  },
  [SETTINGS_SECTION_IDS.coordinationCatalog]: {
    icon: <UsersThree size={16} aria-hidden="true" />,
    render: () => <CoordinationCatalogPane />,
  },
  [SETTINGS_SECTION_IDS.coordinationRecipes]: {
    icon: <CookingPot size={16} aria-hidden="true" />,
    render: () => <CoordinationRecipesPane />,
  },
  [SETTINGS_SECTION_IDS.policy]: {
    icon: <ShieldCheck size={16} aria-hidden="true" />,
    render: () => <PolicySettingsPane />,
  },
  [SETTINGS_SECTION_IDS.recall]: {
    icon: <ClockCounterClockwise size={16} aria-hidden="true" />,
    render: () => <RecallSettingsPane />,
  },
  [SETTINGS_SECTION_IDS.plugins]: {
    icon: <PuzzlePiece size={16} aria-hidden="true" />,
    render: () => <PluginsSettingsPane />,
  },
  [SETTINGS_SECTION_IDS.shortcuts]: {
    icon: <Keyboard size={16} aria-hidden="true" />,
    render: () => <ShortcutsSettingsPane />,
  },
};

let builtinsRegistered = false;

/**
 * Built-in settings categories, self-hosted on the very same extension point
 * plugins contribute to. Registering them here — instead of a private array plus
 * a ternary chain in the dialog — means a plugin can reorder, wrap, replace, or
 * add tabs without touching the dialog.
 *
 * Idempotent: the dialog may mount many times, the registrations are process-wide.
 */
export function ensureBuiltinSettingsSections(): void {
  if (builtinsRegistered) return;
  builtinsRegistered = true;

  for (const section of BUILTIN_SETTINGS_SECTIONS) {
    const content = SECTION_CONTENT[section.id];
    settingsSectionExtensionPoint.contribute({
      id: section.id,
      pluginId: 'host',
      layer: 'builtin',
      priority: 0,
      order: section.order,
      spec: {
        id: section.id,
        title: section.title,
        description: section.description,
        icon: content.icon,
        render: () => <SettingsSectionFrame id={section.id}>{content.render()}</SettingsSectionFrame>,
      },
    });
  }
}

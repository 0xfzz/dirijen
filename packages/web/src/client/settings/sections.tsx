import { settingsSectionExtensionPoint } from '@dirijen/web-sdk/client';
import {
  ChatCircle,
  Keyboard,
  Palette,
  PuzzlePiece,
  ShieldCheck,
  SlidersHorizontal,
  SquaresFour,
  UsersThree,
  Wrench,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { HarnessesManagerContent } from '../harnesses/harnesses-manager-page.tsx';
import { BUILTIN_SETTINGS_SECTIONS, type BuiltinSettingsSectionId } from '../lib/settings-sections.ts';
import { PluginsManagerContent } from '../plugins/manager-page.tsx';
import { CoordinationCatalogPane } from './coordination-catalog-pane.tsx';
import {
  AppearanceSettingsPane,
  GeneralSettingsPane,
  PolicySettingsPane,
  RecallSettingsPane,
  SettingsSectionFrame,
  ShortcutsSettingsPane,
  ToolsSettingsPane,
} from './settings-panes.tsx';

export type { BuiltinSettingsSectionId } from '../lib/settings-sections.ts';
export { BUILTIN_SETTINGS_SECTION_IDS } from '../lib/settings-sections.ts';

const SECTION_CONTENT: Readonly<
  Record<BuiltinSettingsSectionId, { readonly icon: ReactNode; readonly render: () => ReactNode }>
> = {
  general: {
    icon: <SlidersHorizontal size={15} aria-hidden="true" />,
    render: () => <GeneralSettingsPane />,
  },
  appearance: {
    icon: <Palette size={15} aria-hidden="true" />,
    render: () => <AppearanceSettingsPane />,
  },
  harnesses: {
    icon: <SquaresFour size={15} aria-hidden="true" />,
    render: () => <HarnessesManagerContent embedded />,
  },
  tools: {
    icon: <Wrench size={15} aria-hidden="true" />,
    render: () => <ToolsSettingsPane />,
  },
  'coordination-catalog': {
    icon: <UsersThree size={15} aria-hidden="true" />,
    render: () => <CoordinationCatalogPane />,
  },
  policy: {
    icon: <ShieldCheck size={15} aria-hidden="true" />,
    render: () => <PolicySettingsPane />,
  },
  recall: {
    icon: <ChatCircle size={15} aria-hidden="true" />,
    render: () => <RecallSettingsPane />,
  },
  plugins: {
    icon: <PuzzlePiece size={15} aria-hidden="true" />,
    render: () => <PluginsManagerContent embedded />,
  },
  shortcuts: {
    icon: <Keyboard size={15} aria-hidden="true" />,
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

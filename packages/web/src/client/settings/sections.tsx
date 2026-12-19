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

/**
 * Built-in settings categories, self-hosted on the very same extension point plugins
 * contribute to. Registering them here — instead of a private array plus a ternary
 * chain in the dialog — means a plugin can reorder, wrap, replace, or add tabs
 * without touching the dialog.
 */
export const BUILTIN_SETTINGS_SECTION_IDS = [
  'general',
  'appearance',
  'harnesses',
  'tools',
  'coordination-catalog',
  'policy',
  'recall',
  'plugins',
  'shortcuts',
] as const;

export type BuiltinSettingsSectionId = (typeof BUILTIN_SETTINGS_SECTION_IDS)[number];

let builtinsRegistered = false;

/** Idempotent: the dialog may mount many times, the registrations are process-wide. */
export function ensureBuiltinSettingsSections(): void {
  if (builtinsRegistered) return;
  builtinsRegistered = true;

  const contribute = (
    id: BuiltinSettingsSectionId,
    order: number,
    title: string,
    description: string,
    icon: ReactNode,
    render: () => ReactNode,
  ): void => {
    settingsSectionExtensionPoint.contribute({
      id,
      pluginId: 'host',
      layer: 'builtin',
      priority: 0,
      order,
      spec: {
        id,
        title,
        description,
        icon,
        render: () => <SettingsSectionFrame id={id}>{render()}</SettingsSectionFrame>,
      },
    });
  };

  contribute(
    'general',
    10,
    'General',
    'Workspace, gestures, and account.',
    <SlidersHorizontal size={15} aria-hidden="true" />,
    () => <GeneralSettingsPane />,
  );
  contribute(
    'appearance',
    20,
    'Appearance',
    'Light/dark surfaces and themes.',
    <Palette size={15} aria-hidden="true" />,
    () => <AppearanceSettingsPane />,
  );
  contribute(
    'harnesses',
    30,
    'Harnesses',
    'Installed and bring-your-own harnesses.',
    <SquaresFour size={15} aria-hidden="true" />,
    () => <HarnessesManagerContent embedded />,
  );
  contribute(
    'tools',
    35,
    'Tools',
    'Install skills and MCP servers across harnesses.',
    <Wrench size={15} aria-hidden="true" />,
    () => <ToolsSettingsPane />,
  );
  contribute(
    'coordination-catalog',
    38,
    'Agent Catalog',
    'Model-bound agent profiles and cost tiers.',
    <UsersThree size={15} aria-hidden="true" />,
    () => <CoordinationCatalogPane />,
  );
  contribute(
    'policy',
    40,
    'Policy & Rules',
    'Approvals and automated rules.',
    <ShieldCheck size={15} aria-hidden="true" />,
    () => <PolicySettingsPane />,
  );
  contribute(
    'recall',
    45,
    'Recall',
    'Context budget for explicitly mentioned sessions.',
    <ChatCircle size={15} aria-hidden="true" />,
    () => <RecallSettingsPane />,
  );
  contribute(
    'plugins',
    50,
    'Plugins',
    'Installed workspace extensions.',
    <PuzzlePiece size={15} aria-hidden="true" />,
    () => <PluginsManagerContent embedded />,
  );
  contribute(
    'shortcuts',
    60,
    'Shortcuts',
    'Every registered keybinding.',
    <Keyboard size={15} aria-hidden="true" />,
    () => <ShortcutsSettingsPane />,
  );
}

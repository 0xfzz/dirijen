/**
 * Public settings descriptor surface: section ids, metadata, and navigation.
 * Built-in section metadata lives in `lib/settings-sections.ts`; this barrel
 * gives plugins and host callers one import without pulling in React panes.
 */
export {
  BUILTIN_SETTINGS_SECTION_IDS,
  BUILTIN_SETTINGS_SECTIONS,
  type BuiltinSettingsSection,
  type BuiltinSettingsSectionId,
  DEFAULT_SETTINGS_SECTION_ID,
  SETTINGS_SECTION_IDS,
  type SettingsSectionFrameMode,
  type SettingsSectionId,
  settingsSectionFrameMode,
  settingsSectionSelected,
} from '../lib/settings-sections.ts';
export {
  shouldAutoCollapseInstallPanel,
  useInstallDrawer,
} from './install-drawer.ts';
export {
  type SchemaEntityInstallConfig,
  type SchemaEntityManager,
  type SchemaEntityManagerConfig,
  type SchemaEntityRow,
  useSchemaEntityManager,
} from './schema-entity-manager.ts';
export {
  type SchemaLike,
  schemaEntriesFrom,
  schemaEntriesOf,
} from './schema-settings.ts';
export { openSettings, type SettingsNavigationTarget } from './settings-navigation.ts';

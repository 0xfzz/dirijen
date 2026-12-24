/**
 * The plugin-settings view of a JSON schema.
 *
 * Everything schema-shaped lives in `@dirijen/web-sdk/ui` now (the form, the
 * constraints, the validators), so this module only adapts a `PluginSnapshot`
 * into the entries that form renders. Keeping it means a harness row and a
 * plugin row cannot diverge: both feed the same `<SchemaSettingsForm />`.
 */
import type { SchemaSettingEntry, SchemaSettingProperty } from '@dirijen/web-sdk/ui';

export { schemaConstraintsFor } from '@dirijen/web-sdk/ui';
export type { SchemaSettingEntry, SchemaSettingProperty };

/** Back-compat aliases for the names the plugin manager already imports. */
export type PluginSettingPropertyView = SchemaSettingProperty;
export type PluginSettingEntry = SchemaSettingEntry;

export {
  type SchemaLike,
  schemaEntriesFrom,
  schemaEntriesOf,
} from './plugin-settings-entries.ts';

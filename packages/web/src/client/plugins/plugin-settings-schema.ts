/**
 * The plugin-settings view of a JSON schema.
 *
 * Everything schema-shaped lives in `@dirijen/web-sdk/ui` now (the form, the
 * constraints, the validators), so this module only adapts a `PluginSnapshot`
 * into the entries that form renders. Keeping it means a harness row and a
 * plugin row cannot diverge: both feed the same `<SchemaSettingsForm />`.
 */
import type { PluginSnapshot } from '@dirijen/web-sdk/contracts';
import type { SchemaSettingEntry, SchemaSettingProperty } from '@dirijen/web-sdk/ui';

export { schemaConstraintsFor } from '@dirijen/web-sdk/ui';
export type { SchemaSettingEntry, SchemaSettingProperty };

/** Back-compat aliases for the names the plugin manager already imports. */
export type PluginSettingPropertyView = SchemaSettingProperty;
export type PluginSettingEntry = SchemaSettingEntry;

/**
 * Entries for any object-shaped settings schema.
 *
 * Harnesses declare the same schema shape plugins do, so a harness row and a
 * plugin row render through one form instead of two drifting copies.
 */
/** Any object-shaped settings schema (plugins and harnesses declare the same shape). */
export interface SchemaLike {
  readonly properties?: Readonly<Record<string, unknown>> | undefined;
  readonly required?: readonly string[] | undefined;
}

export function schemaEntriesFrom(schema: SchemaLike | null | undefined): SchemaSettingEntry[] {
  const properties = schema?.properties as Readonly<Record<string, SchemaSettingProperty>> | undefined;
  return Object.entries(properties ?? {});
}

export function schemaEntriesOf(plugin: PluginSnapshot): SchemaSettingEntry[] {
  return schemaEntriesFrom(plugin.settingsSchema);
}

/**
 * Pure JSON-schema entry adaptation for plugin/harness settings.
 *
 * Extracted from `plugins/plugin-settings-schema.ts` so entry listing can be
 * modeled without the `@dirijen/web-sdk/ui` settings form re-exports.
 */
import type { PluginSnapshot } from '@dirijen/web-sdk/contracts';
import type { SchemaSettingEntry, SchemaSettingProperty } from '@dirijen/web-sdk/ui';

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

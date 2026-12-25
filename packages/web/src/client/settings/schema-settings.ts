/**
 * Pure JSON-schema entry adaptation shared by plugin and harness settings.
 *
 * The schema form and its constraints live in `@dirijen/web-sdk/ui`; this
 * module only adapts an object-shaped settings schema into `[key, prop]`
 * entries. It stays free of runtime UI imports so formal models and hooks can
 * consume it without pulling React into the graph.
 */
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

/** Adapt any entity that carries a settings schema (plugin, harness, ...). */
export function schemaEntriesOf(entity: {
  readonly settingsSchema?: SchemaLike | null | undefined;
}): SchemaSettingEntry[] {
  return schemaEntriesFrom(entity.settingsSchema);
}

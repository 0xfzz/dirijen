/**
 * Back-compat plugin settings schema surface.
 *
 * Everything schema-shaped lives in `@dirijen/web-sdk/ui` and the generic
 * settings adapter lives in `settings/schema-settings.ts`; this module remains
 * as a re-export shim for existing plugin/lib imports and tests.
 */
import type { SchemaSettingEntry, SchemaSettingProperty } from '@dirijen/web-sdk/ui';

export { schemaConstraintsFor } from '@dirijen/web-sdk/ui';
export type { SchemaSettingEntry, SchemaSettingProperty };

/** Back-compat aliases for the names the plugin manager already imports. */
export type PluginSettingPropertyView = SchemaSettingProperty;
export type PluginSettingEntry = SchemaSettingEntry;

export { type SchemaLike, schemaEntriesFrom, schemaEntriesOf } from '../settings/schema-settings.ts';

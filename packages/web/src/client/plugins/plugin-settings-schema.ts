import type { PluginSettingProperty } from '@dirijen/web-sdk';
import type { PluginSnapshot } from '@dirijen/web-sdk/contracts';
import type { SchemaFieldConstraints } from '../lib/form-validation.ts';

/** JSON-schema property view including optional validation constraints from plugin manifests. */
export interface PluginSettingPropertyView extends PluginSettingProperty {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly pattern?: string;
  readonly format?: string;
}

export type PluginSettingEntry = readonly [string, PluginSettingPropertyView];

export function schemaEntriesOf(plugin: PluginSnapshot): PluginSettingEntry[] {
  const properties = plugin.settingsSchema?.properties as
    | Readonly<Record<string, PluginSettingPropertyView>>
    | undefined;
  return Object.entries(properties ?? {});
}

export function schemaConstraintsFor(
  prop: PluginSettingPropertyView,
  required: boolean,
): SchemaFieldConstraints {
  const isEnum = Array.isArray(prop.enum) && prop.enum.length > 0;
  const kind: SchemaFieldConstraints['kind'] = isEnum
    ? 'enum'
    : prop.type === 'boolean'
      ? 'boolean'
      : prop.type === 'integer'
        ? 'integer'
        : prop.type === 'number'
          ? 'number'
          : 'string';
  return {
    kind,
    required,
    minLength: prop.minLength,
    maxLength: prop.maxLength,
    minimum: prop.minimum,
    maximum: prop.maximum,
    pattern: prop.pattern,
    format: prop.format,
  };
}

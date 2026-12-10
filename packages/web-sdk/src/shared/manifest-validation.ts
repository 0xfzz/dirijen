/**
 * Shared structural validators for plugin and adapter manifests.
 */

import type { PluginSettingProperty, PluginSettingsSchema } from '../plugins/manifest.ts';

export const SLUG_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export const ALLOWED_SETTING_TYPES: ReadonlySet<string> = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'array',
]);

/** Collect problems in a `settingsSchema` object (`[]` when valid). */
export function settingsSchemaProblems(schema: unknown): string[] {
  const problems: string[] = [];
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
    problems.push('settingsSchema must be an object');
    return problems;
  }
  const candidate = schema as Partial<PluginSettingsSchema>;
  if (candidate.type !== 'object') problems.push("settingsSchema.type must be 'object'");
  const properties = candidate.properties;
  if (properties === undefined) return problems;
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    problems.push('settingsSchema.properties must be an object');
    return problems;
  }
  for (const [key, raw] of Object.entries(properties)) {
    const property = raw as Partial<PluginSettingProperty>;
    if (typeof property !== 'object' || property === null) {
      problems.push(`settingsSchema.properties.${key} must be an object`);
      continue;
    }
    if (typeof property.type !== 'string' || !ALLOWED_SETTING_TYPES.has(property.type)) {
      problems.push(`settingsSchema.properties.${key}.type is not a supported setting type`);
    }
    if (property.type === 'array' && property.items === undefined) {
      problems.push(`settingsSchema.properties.${key}.items is required for an array setting`);
    }
    if (property.enum !== undefined && !Array.isArray(property.enum)) {
      problems.push(`settingsSchema.properties.${key}.enum must be an array`);
    }
  }
  return problems;
}

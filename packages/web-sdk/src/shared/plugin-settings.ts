/**
 * Settings validation for the JSON-Schema subset a plugin manifest may declare
 * (`PluginSettingsSchema`). Lives in `shared/` so the lifecycle manager does not
 * need a runtime dependency on `server/`.
 *
 * Deliberately small: object settings with scalar/array properties, `enum`,
 * `required`, `default`, and `additionalProperties`. That is exactly what the
 * auto-generated Plugin Manager form needs, and nothing more — a plugin with a
 * richer schema validates inside its own `onSettingsChange`.
 */

import type { PluginSettingProperty, PluginSettingsSchema } from '../plugins/manifest.ts';

export type SettingsValidation =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly problems: readonly string[] };

function matchesType(property: PluginSettingProperty, value: unknown): boolean {
  switch (property.type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    default: {
      const exhaustive: never = property.type;
      return exhaustive;
    }
  }
}

/**
 * Validate `raw` against `schema`, filling `default` for absent properties.
 * Unknown properties are dropped unless `additionalProperties` is `true`.
 */
export function validatePluginSettings(
  schema: PluginSettingsSchema | undefined,
  raw: unknown,
): SettingsValidation {
  if (!schema) return { ok: true, value: (raw as Record<string, unknown>) ?? {} };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, problems: ['settings must be an object'] };
  }

  const input = raw as Record<string, unknown>;
  const properties = schema.properties ?? {};
  const problems: string[] = [];
  const value: Record<string, unknown> = {};

  for (const [key, property] of Object.entries(properties)) {
    const candidate = input[key];
    if (candidate === undefined) {
      if (property.default !== undefined) {
        value[key] = property.default;
        continue;
      }
      if (schema.required?.includes(key)) problems.push(`'${key}' is required`);
      continue;
    }
    if (!matchesType(property, candidate)) {
      problems.push(`'${key}' must be of type ${property.type}`);
      continue;
    }
    if (property.enum && !property.enum.includes(candidate as string | number)) {
      problems.push(`'${key}' must be one of: ${property.enum.join(', ')}`);
      continue;
    }
    value[key] = candidate;
  }

  if (schema.additionalProperties === true) {
    for (const [key, candidate] of Object.entries(input)) {
      if (!(key in properties)) value[key] = candidate;
    }
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, value };
}

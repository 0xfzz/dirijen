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

import * as v from 'valibot';
import type { PluginSettingProperty, PluginSettingsSchema } from '../plugins/manifest.ts';
import { type SchemaFieldConstraints, validateSchemaValue } from './schema-validation.ts';

export type SettingsValidation =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly problems: readonly string[] };

/** Map a `PluginSettingProperty` onto the unified schema field constraints. */
export function schemaConstraintsForProperty(
  property: PluginSettingProperty,
  required: boolean,
): SchemaFieldConstraints {
  const isEnum = Array.isArray(property.enum) && property.enum.length > 0;
  return {
    kind: isEnum ? 'enum' : property.type,
    required,
    itemType: property.items?.type,
    minLength: property.minLength,
    maxLength: property.maxLength,
    minimum: property.minimum,
    maximum: property.maximum,
    pattern: property.pattern,
    format: property.format,
  };
}

function propertyTypeSchema(property: PluginSettingProperty): v.GenericSchema<unknown> {
  const message = `must be of type ${property.type}`;
  switch (property.type) {
    case 'string':
      return v.string(message);
    case 'number':
      return v.pipe(v.number(message), v.finite(message));
    case 'integer':
      return v.pipe(v.number(message), v.integer(message));
    case 'boolean':
      return v.boolean(message);
    case 'array':
      return v.array(v.unknown(), message);
    default:
      return v.never(message);
  }
}

const ROOT_SETTINGS_SCHEMA = v.record(v.string(), v.unknown());

/**
 * Validate `raw` against `schema`, filling `default` for absent properties.
 * Unknown properties are dropped unless `additionalProperties` is `true`.
 */
export function validatePluginSettings(
  schema: PluginSettingsSchema | undefined,
  raw: unknown,
): SettingsValidation {
  if (!schema) return { ok: true, value: (raw as Record<string, unknown>) ?? {} };
  const root = v.safeParse(ROOT_SETTINGS_SCHEMA, raw);
  if (!root.success || Array.isArray(raw)) {
    return { ok: false, problems: ['settings must be an object'] };
  }

  const input = root.output;
  const properties = schema.properties ?? {};
  const requiredSet = new Set(schema.required ?? []);
  const problems: string[] = [];
  const value: Record<string, unknown> = {};

  for (const [key, property] of Object.entries(properties)) {
    const candidate = input[key];
    if (candidate === undefined) {
      if (property.default !== undefined) {
        value[key] = property.default;
        continue;
      }
      if (requiredSet.has(key)) problems.push(`'${key}' is required`);
      continue;
    }

    const typed = v.safeParse(propertyTypeSchema(property), candidate);
    if (!typed.success) {
      problems.push(`'${key}' ${typed.issues[0].message}`);
      continue;
    }

    if (property.enum !== undefined) {
      const allowed = property.enum;
      const enumSchema = v.pipe(
        v.unknown(),
        v.check(
          (item: unknown) => allowed.includes(item as string | number),
          `must be one of: ${allowed.join(', ')}`,
        ),
      );
      const enumResult = v.safeParse(enumSchema, candidate);
      if (!enumResult.success) {
        problems.push(`'${key}' ${enumResult.issues[0].message}`);
        continue;
      }
    }

    const constraints = schemaConstraintsForProperty(property, requiredSet.has(key));
    const constraintSchema = v.pipe(
      v.unknown(),
      v.check(
        (item: unknown) => validateSchemaValue(constraints, item) === null,
        (issue) => validateSchemaValue(constraints, issue.input) ?? 'Invalid value.',
      ),
    );
    const constrained = v.safeParse(constraintSchema, candidate);
    if (!constrained.success) {
      problems.push(`'${key}': ${constrained.issues[0].message}`);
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

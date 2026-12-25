/**
 * Shared valibot schemas for plugin and adapter manifest validation.
 */

import { isRecord } from '@dirijen/protocol';
import * as v from 'valibot';
import { PLUGIN_SETTING_TYPES } from './plugin-vocabularies.ts';

export const SLUG_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Backwards-compatible set view of the canonical {@link PLUGIN_SETTING_TYPES} list. */
export const ALLOWED_SETTING_TYPES: ReadonlySet<string> = new Set(PLUGIN_SETTING_TYPES);

type CheckMessage = v.ErrorMessage<v.CheckIssue<unknown>>;

function checked(predicate: (value: unknown) => boolean, message: CheckMessage): v.GenericSchema<unknown> {
  return v.pipe(v.unknown(), v.check(predicate, message));
}

/** Schema for a list of non-empty plugin id references (`requires`/`after`/`before`). */
export function nonEmptyStringArraySchema(field: string): v.GenericSchema<unknown> {
  return v.pipe(
    v.unknown(),
    v.check((value) => Array.isArray(value), `${field} must be an array`),
    v.check(
      (value) =>
        !Array.isArray(value) || value.every((item) => typeof item === 'string' && item.trim() !== ''),
      `${field} must contain only non-empty strings`,
    ),
  );
}

/** Collect problems in a `settingsSchema` object (`[]` when valid). */
export function settingsSchemaProblems(schema: unknown): string[] {
  const root = v.safeParse(
    checked((value) => isRecord(value), 'settingsSchema must be an object'),
    schema,
  );
  if (!root.success) return root.issues.map((issue) => issue.message);

  const schemaRecord = schema as Record<string, unknown>;
  const shape = v.safeParse(
    v.looseObject({
      type: checked((value) => value === 'object', "settingsSchema.type must be 'object'"),
      properties: v.optional(
        checked((value) => isRecord(value), 'settingsSchema.properties must be an object'),
      ),
    }),
    { type: schemaRecord['type'], properties: schemaRecord['properties'], ...schemaRecord },
  );
  const problems = shape.success ? [] : shape.issues.map((issue) => issue.message);

  if (!isRecord(schema) || !isRecord(schema['properties'])) return problems;
  for (const [key, raw] of Object.entries(schema['properties'])) {
    const prefix = `settingsSchema.properties.${key}`;
    const propertyGate = v.safeParse(
      checked((value) => isRecord(value), `${prefix} must be an object`),
      raw,
    );
    if (!propertyGate.success) {
      problems.push(...propertyGate.issues.map((issue) => issue.message));
      continue;
    }

    const propertyRecord = raw as Record<string, unknown>;
    const property = v.safeParse(
      v.looseObject({
        type: checked(
          (value) => typeof value === 'string' && ALLOWED_SETTING_TYPES.has(value),
          `${prefix}.type is not a supported setting type`,
        ),
        items: checked(
          (value) => !(propertyRecord['type'] === 'array' && value === undefined),
          `${prefix}.items is required for an array setting`,
        ),
        enum: v.optional(checked((value) => Array.isArray(value), `${prefix}.enum must be an array`)),
      }),
      {
        type: propertyRecord['type'],
        items: propertyRecord['items'],
        enum: propertyRecord['enum'],
        ...propertyRecord,
      },
    );
    if (!property.success) {
      problems.push(...property.issues.map((issue) => issue.message));
    }
  }
  return problems;
}

/**
 * DIRECT — exercises `packages/web-sdk/src/shared/manifest-validation.ts`
 * (`settingsSchemaProblems`, `nonEmptyStringArraySchema`, and the canonical
 * `ALLOWED_SETTING_TYPES`/`PLUGIN_SETTING_TYPES` single source) via valibot.
 *
 * State: `lastCase` selects one of 12 schema/array fixtures; `caseHolds`
 * records the evaluated result in the action.
 * Bounds: fixed literal fixtures; no generated combinations.
 * Properties: valid object settings schemas return no problems; non-object
 * roots/properties and unsupported property types report issues; array
 * properties require `items`; enum must be an array; every canonical setting
 * type is accepted; non-empty string array schema accepts arrays of non-empty
 * strings only.
 * Exclusions: manifest file I/O/cross-field rules beyond settingsSchema,
 * valibot locale/message wording, plugin resolver/trust checks.
 */
import { safeParse } from 'valibot';
import {
  ALLOWED_SETTING_TYPES,
  nonEmptyStringArraySchema,
  settingsSchemaProblems,
} from '../src/shared/manifest-validation.ts';
import { PLUGIN_SETTING_TYPES } from '../src/shared/plugin-vocabularies.ts';

type CaseId =
  | 'valid_empty'
  | 'valid_properties'
  | 'root_not_object'
  | 'properties_not_object'
  | 'property_not_object'
  | 'bad_type'
  | 'array_missing_items'
  | 'array_with_items'
  | 'enum_not_array'
  | 'canonical_setting_types'
  | 'array_schema_valid'
  | 'array_schema_invalid';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'valid_empty') return settingsSchemaProblems({ type: 'object' }).length === 0;
  if (id === 'valid_properties') {
    return (
      settingsSchemaProblems({
        type: 'object',
        properties: {
          name: { type: 'string' },
          count: { type: 'integer' },
          enabled: { type: 'boolean' },
          tags: { type: 'array', items: { type: 'string' } },
        },
      }).length === 0
    );
  }
  if (id === 'root_not_object') return settingsSchemaProblems('nope').length > 0;
  if (id === 'properties_not_object') {
    return settingsSchemaProblems({ type: 'object', properties: 3 }).length > 0;
  }
  if (id === 'property_not_object') {
    return settingsSchemaProblems({ type: 'object', properties: { name: 'string' } }).length > 0;
  }
  if (id === 'bad_type') {
    return settingsSchemaProblems({ type: 'object', properties: { x: { type: 'date' } } }).length > 0;
  }
  if (id === 'array_missing_items') {
    return settingsSchemaProblems({ type: 'object', properties: { x: { type: 'array' } } }).length > 0;
  }
  if (id === 'array_with_items') {
    return (
      settingsSchemaProblems({
        type: 'object',
        properties: { x: { type: 'array', items: { type: 'string' } } },
      }).length === 0
    );
  }
  if (id === 'enum_not_array') {
    return (
      settingsSchemaProblems({
        type: 'object',
        properties: { x: { type: 'string', enum: 'a' } },
      }).length > 0
    );
  }
  if (id === 'canonical_setting_types') {
    if (ALLOWED_SETTING_TYPES.size !== PLUGIN_SETTING_TYPES.length) return false;
    for (const type of PLUGIN_SETTING_TYPES) {
      if (!ALLOWED_SETTING_TYPES.has(type)) return false;
      const property = type === 'array' ? { type, items: { type: 'string' } } : { type };
      if (settingsSchemaProblems({ type: 'object', properties: { x: property } }).length > 0) {
        return false;
      }
    }
    return true;
  }
  const schema = nonEmptyStringArraySchema('requires');
  if (id === 'array_schema_valid') {
    return (
      schemaCheck(schema, ['a', 'b']) &&
      schemaCheck(schema, []) &&
      !schemaCheck(schema, ['a', '']) &&
      !schemaCheck(schema, ['a', 1])
    );
  }
  return !schemaCheck(schema, 'a') && schemaCheck(schema, ['ok']);
};

const schemaCheck = (schema: ReturnType<typeof nonEmptyStringArraySchema>, value: unknown): boolean =>
  safeParse(schema, value).success;

export const checkManifestValidationCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const manifestValidationCasesHold = () => lastCase === 'none' || caseHolds;

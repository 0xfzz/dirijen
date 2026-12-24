/**
 * DIRECT — exercises `packages/web-sdk/src/shared/plugin-settings.ts`
 * (`validatePluginSettings`, `schemaConstraintsForProperty`) via valibot and
 * `packages/web-sdk/src/shared/schema-validation.ts` constraint checks.
 *
 * State: evaluated family (`target`), schema/raw selection keys, an
 * `additionalProperties` flag, constraint-mapping kind/result, and observable
 * result facts (accepted, problem text, own-key presence, prototype safety).
 * Actions: nondeterministically choose a schema/raw pair for no-schema,
 * defaults, additional-properties, or property-validation families, plus a
 * constraint-mapping property choice.
 * Bounds: literal schema/raw selections; `additionalProperties` boolean; no
 * generated values beyond the declared selection unions.
 * Properties: no-schema accepts undefined/plain objects but rejects
 * null/arrays/scalars with the object-required problem; defaults fill valid
 * values and reject type/enum/constraint-invalid defaults; additional
 * properties copy only own non-declared keys (including inherited-name keys
 * like `toString`/`constructor`) and keep JSON `__proto__` as own data without
 * prototype pollution; property type/integer/boolean/array/enum/length/
 * pattern/email/min/max/required constraints enforce; constraints mapping
 * mirrors enum/array/string fields.
 * Exclusions: manifest parsing, plugin lifecycle settings persistence, URI
 * format check (`URL` unavailable in the TLA-ts Node realm), valibot message
 * wording beyond problem presence.
 */
import type { PluginSettingProperty, PluginSettingsSchema } from '../src/plugins/manifest.ts';
import { schemaConstraintsForProperty, validatePluginSettings } from '../src/shared/plugin-settings.ts';

type Target = 'none' | 'no_schema' | 'default' | 'additional' | 'property' | 'mapping';
type NoSchemaRaw =
  | 'undefined'
  | 'null'
  | 'array'
  | 'string'
  | 'number'
  | 'boolean'
  | 'object'
  | 'proto_object';
type DefaultRaw =
  | 'default_valid'
  | 'default_invalid_type'
  | 'default_invalid_enum'
  | 'default_invalid_constraint';
type AdditionalRaw =
  | 'addl_empty'
  | 'addl_extra'
  | 'addl_prototype_keys'
  | 'addl_proto_extra'
  | 'addl_declared_a';
type PropertySchema =
  | 'string_min'
  | 'required_string'
  | 'integer_enum'
  | 'boolean_only'
  | 'array_items'
  | 'number_bounds'
  | 'empty_enum'
  | 'pattern'
  | 'email';
type PropertyRaw =
  | 'empty'
  | 'a_short_string'
  | 'a_ok_string'
  | 'a_int'
  | 'a_fraction'
  | 'a_bool'
  | 'a_array_ok'
  | 'a_array_bad'
  | 'a_enum_valid'
  | 'a_enum_invalid'
  | 'a_out_of_range'
  | 'a_pattern_ok'
  | 'a_email_ok';
type SchemaKey = 'none' | PropertySchema;
type RawKey = 'none' | NoSchemaRaw | DefaultRaw | AdditionalRaw | PropertyRaw;
type MappingKind = 'enum_present' | 'enum_empty' | 'array' | 'string';
type MappingKey = 'none' | MappingKind;

let target: Target = 'none';
let schemaKey: SchemaKey = 'none';
let rawKey: RawKey = 'none';
let allowAdditional = false;
let mappingKey: MappingKey = 'none';
let mappingOk = false;
let resultOk = false;
let problemText = '';
let hasA = false;
let aIsSeven = false;
let hasExtra = false;
let hasSafe = false;
let toStringOwn = false;
let constructorOwn = false;
let protoOwn = false;
let protoPlain = true;
let pollutionFree = true;

interface Observation {
  readonly resultOk: boolean;
  readonly problemText: string;
  readonly hasA: boolean;
  readonly aIsSeven: boolean;
  readonly hasExtra: boolean;
  readonly hasSafe: boolean;
  readonly toStringOwn: boolean;
  readonly constructorOwn: boolean;
  readonly protoOwn: boolean;
  readonly protoPlain: boolean;
  readonly pollutionFree: boolean;
}

const observeResult = (result: ReturnType<typeof validatePluginSettings>): Observation => {
  const value = result.ok ? result.value : {};
  return {
    resultOk: result.ok,
    problemText: result.ok ? '' : result.problems.join(' | '),
    hasA: result.ok && Object.hasOwn(value, 'a'),
    aIsSeven: result.ok && value['a'] === 7,
    hasExtra: result.ok && Object.hasOwn(value, 'extra'),
    hasSafe: result.ok && Object.hasOwn(value, 'safe'),
    toStringOwn: result.ok && Object.hasOwn(value, 'toString'),
    constructorOwn: result.ok && Object.hasOwn(value, 'constructor'),
    protoOwn: result.ok && Object.hasOwn(value, '__proto__'),
    protoPlain: result.ok ? Object.getPrototypeOf(value) === Object.prototype : true,
    pollutionFree:
      ({} as { polluted?: unknown }).polluted === undefined && (result.ok ? !('polluted' in value) : true),
  };
};

const noSchemaRawValue = (raw: NoSchemaRaw): unknown => {
  if (raw === 'undefined') return undefined;
  if (raw === 'null') return null;
  if (raw === 'array') return [];
  if (raw === 'string') return 'x';
  if (raw === 'number') return 1;
  if (raw === 'boolean') return true;
  if (raw === 'proto_object') return JSON.parse('{"__proto__":{"polluted":true},"a":1}') as unknown;
  return { a: 1 };
};

const defaultSchema = (raw: DefaultRaw): PluginSettingsSchema => {
  if (raw === 'default_valid') {
    return { type: 'object', properties: { a: { type: 'number', default: 7 } } };
  }
  if (raw === 'default_invalid_type') {
    return { type: 'object', properties: { a: { type: 'number', default: 'x' } } };
  }
  if (raw === 'default_invalid_enum') {
    return {
      type: 'object',
      properties: { a: { type: 'string', enum: ['a', 'b'], default: 'c' } },
    };
  }
  return {
    type: 'object',
    properties: { a: { type: 'string', minLength: 3, default: 'x' } },
  };
};

const additionalRawValue = (raw: AdditionalRaw): unknown => {
  if (raw === 'addl_empty') return {};
  if (raw === 'addl_extra') return { a: 'x', extra: 1 };
  if (raw === 'addl_declared_a') return { a: 'x' };
  if (raw === 'addl_prototype_keys') return { a: 'x', toString: 'own-tostring', constructor: 'own' };
  return JSON.parse('{"a":"x","__proto__":{"polluted":true},"safe":"y"}') as unknown;
};

const propertySchema = (schema: PropertySchema): PluginSettingsSchema => {
  if (schema === 'string_min') {
    return { type: 'object', properties: { a: { type: 'string', minLength: 2 } } };
  }
  if (schema === 'required_string') {
    return {
      type: 'object',
      properties: { a: { type: 'string', minLength: 3 } },
      required: ['a'],
    };
  }
  if (schema === 'integer_enum') {
    return { type: 'object', properties: { a: { type: 'integer', enum: [1, 2] } } };
  }
  if (schema === 'boolean_only') {
    return { type: 'object', properties: { a: { type: 'boolean' } } };
  }
  if (schema === 'array_items') {
    return {
      type: 'object',
      properties: { a: { type: 'array', items: { type: 'string' } } },
    };
  }
  if (schema === 'number_bounds') {
    return {
      type: 'object',
      properties: { a: { type: 'number', minimum: 1, maximum: 5 } },
    };
  }
  if (schema === 'empty_enum') {
    return { type: 'object', properties: { a: { type: 'string', enum: [] } } };
  }
  if (schema === 'pattern') {
    return { type: 'object', properties: { a: { type: 'string', pattern: '^a+$' } } };
  }
  return { type: 'object', properties: { a: { type: 'string', format: 'email' } } };
};

const propertyRawValue = (raw: PropertyRaw): Record<string, unknown> => {
  if (raw === 'empty') return {};
  if (raw === 'a_short_string') return { a: 'x' };
  if (raw === 'a_ok_string') return { a: 'xyz' };
  if (raw === 'a_int') return { a: 2 };
  if (raw === 'a_fraction') return { a: 1.5 };
  if (raw === 'a_bool') return { a: true };
  if (raw === 'a_array_ok') return { a: ['x'] };
  if (raw === 'a_array_bad') return { a: [1] };
  if (raw === 'a_enum_valid') return { a: 2 };
  if (raw === 'a_enum_invalid') return { a: 3 };
  if (raw === 'a_out_of_range') return { a: 9 };
  if (raw === 'a_pattern_ok') return { a: 'aa' };
  return { a: 'a@b.co' };
};

const mappingProperty = (kind: MappingKind): PluginSettingProperty => {
  if (kind === 'enum_present') return { type: 'string', enum: ['a'] };
  if (kind === 'enum_empty') return { type: 'string', enum: [] };
  if (kind === 'array') {
    return { type: 'array', items: { type: 'number' }, minLength: 1, maxLength: 3 };
  }
  return { type: 'string', minLength: 2, maxLength: 4, pattern: '^a', format: 'email' };
};

export const evaluateNoSchema = (raw: NoSchemaRaw) => {
  target = 'no_schema';
  schemaKey = 'none';
  rawKey = raw;
  allowAdditional = false;
  mappingKey = 'none';
  mappingOk = false;
  const observed = observeResult(validatePluginSettings(undefined, noSchemaRawValue(raw)));
  resultOk = observed.resultOk;
  problemText = observed.problemText;
  hasA = observed.hasA;
  aIsSeven = observed.aIsSeven;
  hasExtra = observed.hasExtra;
  hasSafe = observed.hasSafe;
  toStringOwn = observed.toStringOwn;
  constructorOwn = observed.constructorOwn;
  protoOwn = observed.protoOwn;
  protoPlain = observed.protoPlain;
  pollutionFree = observed.pollutionFree;
};

export const evaluateDefaults = (raw: DefaultRaw) => {
  target = 'default';
  schemaKey = 'none';
  rawKey = raw;
  allowAdditional = false;
  mappingKey = 'none';
  mappingOk = false;
  const observed = observeResult(validatePluginSettings(defaultSchema(raw), {}));
  resultOk = observed.resultOk;
  problemText = observed.problemText;
  hasA = observed.hasA;
  aIsSeven = observed.aIsSeven;
  hasExtra = observed.hasExtra;
  hasSafe = observed.hasSafe;
  toStringOwn = observed.toStringOwn;
  constructorOwn = observed.constructorOwn;
  protoOwn = observed.protoOwn;
  protoPlain = observed.protoPlain;
  pollutionFree = observed.pollutionFree;
};

export const evaluateAdditional = (raw: AdditionalRaw, additional: boolean) => {
  target = 'additional';
  schemaKey = 'none';
  rawKey = raw;
  allowAdditional = additional;
  mappingKey = 'none';
  mappingOk = false;
  const schema: PluginSettingsSchema = {
    type: 'object',
    properties: { a: { type: 'string' } },
    additionalProperties: additional,
  };
  const observed = observeResult(validatePluginSettings(schema, additionalRawValue(raw)));
  resultOk = observed.resultOk;
  problemText = observed.problemText;
  hasA = observed.hasA;
  aIsSeven = observed.aIsSeven;
  hasExtra = observed.hasExtra;
  hasSafe = observed.hasSafe;
  toStringOwn = observed.toStringOwn;
  constructorOwn = observed.constructorOwn;
  protoOwn = observed.protoOwn;
  protoPlain = observed.protoPlain;
  pollutionFree = observed.pollutionFree;
};

export const evaluateProperty = (schema: PropertySchema, raw: PropertyRaw) => {
  target = 'property';
  schemaKey = schema;
  rawKey = raw;
  allowAdditional = false;
  mappingKey = 'none';
  mappingOk = false;
  const observed = observeResult(validatePluginSettings(propertySchema(schema), propertyRawValue(raw)));
  resultOk = observed.resultOk;
  problemText = observed.problemText;
  hasA = observed.hasA;
  aIsSeven = observed.aIsSeven;
  hasExtra = observed.hasExtra;
  hasSafe = observed.hasSafe;
  toStringOwn = observed.toStringOwn;
  constructorOwn = observed.constructorOwn;
  protoOwn = observed.protoOwn;
  protoPlain = observed.protoPlain;
  pollutionFree = observed.pollutionFree;
};

export const evaluateConstraintsMapping = (kind: MappingKind) => {
  target = 'mapping';
  schemaKey = 'none';
  rawKey = 'none';
  allowAdditional = false;
  mappingKey = kind;
  const observed = observeResult(validatePluginSettings(undefined, undefined));
  resultOk = observed.resultOk;
  problemText = observed.problemText;
  hasA = observed.hasA;
  aIsSeven = observed.aIsSeven;
  hasExtra = observed.hasExtra;
  hasSafe = observed.hasSafe;
  toStringOwn = observed.toStringOwn;
  constructorOwn = observed.constructorOwn;
  protoOwn = observed.protoOwn;
  protoPlain = observed.protoPlain;
  pollutionFree = observed.pollutionFree;
  const required = kind === 'enum_present' || kind === 'string';
  const constraints = schemaConstraintsForProperty(mappingProperty(kind), required);
  if (kind === 'enum_present') {
    mappingOk = constraints.kind === 'enum' && constraints.required === true;
  } else if (kind === 'enum_empty') {
    mappingOk = constraints.kind === 'string' && constraints.required === false;
  } else if (kind === 'array') {
    mappingOk =
      constraints.kind === 'array' &&
      constraints.itemType === 'number' &&
      constraints.minLength === 1 &&
      constraints.maxLength === 3;
  } else {
    mappingOk =
      constraints.kind === 'string' &&
      constraints.minLength === 2 &&
      constraints.maxLength === 4 &&
      constraints.pattern === '^a' &&
      constraints.format === 'email' &&
      constraints.required === true;
  }
};

export const noSchemaNonObjectRejected = () => {
  if (target !== 'no_schema') return true;
  const nonObject =
    rawKey === 'null' ||
    rawKey === 'array' ||
    rawKey === 'string' ||
    rawKey === 'number' ||
    rawKey === 'boolean';
  if (!nonObject) return true;
  return !resultOk && problemText === 'settings must be an object';
};

export const noSchemaUndefinedAndObjectAccepted = () => {
  if (target !== 'no_schema') return true;
  if (rawKey === 'undefined') return resultOk && !hasA;
  if (rawKey === 'object') return resultOk && hasA;
  if (rawKey === 'proto_object') {
    return resultOk && hasA && protoOwn && protoPlain && pollutionFree;
  }
  return true;
};

export const invalidDefaultsRejected = () => {
  if (target !== 'default') return true;
  if (rawKey === 'default_valid') return resultOk && hasA && aIsSeven && problemText === '';
  const invalid =
    rawKey === 'default_invalid_type' ||
    rawKey === 'default_invalid_enum' ||
    rawKey === 'default_invalid_constraint';
  if (!invalid) return true;
  return !resultOk && problemText.includes("'a' has an invalid default");
};

export const additionalPropertiesOwnKeysHandled = () => {
  if (target !== 'additional') return true;
  if (!resultOk) return false;
  if (rawKey === 'addl_empty') return !hasA && !hasExtra;
  if (rawKey === 'addl_declared_a') return hasA;
  if (rawKey === 'addl_extra') return hasA && hasExtra === allowAdditional;
  if (rawKey === 'addl_prototype_keys') {
    return hasA && toStringOwn === allowAdditional && constructorOwn === allowAdditional;
  }
  return true;
};

export const additionalProtoKeyIsSafeOwnData = () => {
  if (target !== 'additional') return true;
  if (rawKey !== 'addl_proto_extra') return true;
  if (!resultOk || !hasA || !protoPlain || !pollutionFree) return false;
  return allowAdditional ? protoOwn && hasSafe : !protoOwn && !hasSafe;
};

const expectedPropertyType = (schema: SchemaKey): string => {
  if (schema === 'integer_enum') return 'integer';
  if (schema === 'array_items') return 'array';
  if (schema === 'number_bounds') return 'number';
  if (schema === 'boolean_only') return 'boolean';
  return 'string';
};

const rawMatchesSchemaType = (schema: SchemaKey, raw: RawKey): boolean => {
  const type = expectedPropertyType(schema);
  if (raw === 'a_short_string' || raw === 'a_ok_string' || raw === 'a_pattern_ok' || raw === 'a_email_ok') {
    return type === 'string';
  }
  if (
    raw === 'a_int' ||
    raw === 'a_fraction' ||
    raw === 'a_enum_valid' ||
    raw === 'a_enum_invalid' ||
    raw === 'a_out_of_range'
  ) {
    return type === 'number' || (type === 'integer' && raw !== 'a_fraction');
  }
  if (raw === 'a_bool') return type === 'boolean';
  if (raw === 'a_array_ok' || raw === 'a_array_bad') return type === 'array';
  return true;
};

export const propertyTypeMismatchRejected = () => {
  if (target !== 'property' || rawKey === 'empty') return true;
  if (rawMatchesSchemaType(schemaKey, rawKey)) return true;
  return !resultOk && problemText.includes(`'a' must be of type ${expectedPropertyType(schemaKey)}`);
};

export const requiredAndOptionalAbsentContract = () => {
  if (target !== 'property' || rawKey !== 'empty') return true;
  if (schemaKey === 'required_string') {
    return !resultOk && problemText.includes("'a' is required");
  }
  return resultOk && !hasA;
};

export const emptyEnumRejectsEveryValue = () => {
  if (target !== 'property' || schemaKey !== 'empty_enum' || rawKey === 'empty') return true;
  if (!rawMatchesSchemaType(schemaKey, rawKey)) return true;
  return !resultOk && problemText.includes('must be one of');
};

export const integerEnumMembershipEnforced = () => {
  if (target !== 'property' || schemaKey !== 'integer_enum') return true;
  if (!rawMatchesSchemaType(schemaKey, rawKey)) return true;
  if (rawKey === 'a_int' || rawKey === 'a_enum_valid') return resultOk && hasA;
  if (rawKey === 'a_enum_invalid' || rawKey === 'a_out_of_range') {
    return !resultOk && problemText.includes('must be one of');
  }
  return true;
};

export const stringAndFormatConstraintsEnforced = () => {
  if (target !== 'property') return true;
  if (schemaKey === 'string_min') {
    if (rawKey === 'a_short_string') return !resultOk && problemText.includes('at least 2');
    if (rawKey === 'a_ok_string' || rawKey === 'a_pattern_ok') return resultOk && hasA;
  }
  if (schemaKey === 'required_string') {
    if (rawKey === 'a_short_string' || rawKey === 'a_pattern_ok') {
      return !resultOk && problemText.includes('at least 3');
    }
    if (rawKey === 'a_ok_string') return resultOk && hasA;
  }
  if (schemaKey === 'pattern') {
    if (rawKey === 'a_pattern_ok') return resultOk && hasA;
    if (rawKey === 'a_short_string' || rawKey === 'a_ok_string') {
      return !resultOk && problemText.includes('expected format');
    }
  }
  if (schemaKey === 'email') {
    if (rawKey === 'a_email_ok') return resultOk && hasA;
    if (rawKey === 'a_short_string' || rawKey === 'a_ok_string') {
      return !resultOk && problemText.includes('email');
    }
  }
  return true;
};

export const numberBoundsEnforced = () => {
  if (target !== 'property' || schemaKey !== 'number_bounds') return true;
  if (
    rawKey === 'a_int' ||
    rawKey === 'a_fraction' ||
    rawKey === 'a_enum_valid' ||
    rawKey === 'a_enum_invalid'
  ) {
    return resultOk && hasA;
  }
  if (rawKey === 'a_out_of_range') return !resultOk && problemText.includes('at most 5');
  return true;
};

export const arrayItemsValidated = () => {
  if (target !== 'property' || schemaKey !== 'array_items') return true;
  if (rawKey === 'a_array_ok') return resultOk && hasA;
  if (rawKey === 'a_array_bad') {
    return !resultOk && problemText.includes('Every item must be of type string');
  }
  return true;
};

export const booleanValueAccepted = () => {
  if (target !== 'property' || schemaKey !== 'boolean_only') return true;
  return rawKey !== 'a_bool' || (resultOk && hasA);
};

export const constraintsMappingHolds = () => target !== 'mapping' || mappingOk;

export const mappingKindTracked = () => target !== 'mapping' || mappingKey !== 'none' || mappingOk === false;

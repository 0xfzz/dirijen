/**
 * Safe JSON-Schema subset validation for agent tool inputs.
 *
 * Pure, bounded (depth/node limits), and free of `eval`/dynamic codegen.
 * Unsupported schema keywords are rejected with explicit issues.
 */
import { HttpError } from '../shared/http-error.ts';
import {
  cloneJsonValue,
  isAgentToolJsonType,
  isPlainRecord,
  type JsonWalkState,
  jsonEqual,
  jsonValueIssues,
} from './agent-tool-json.ts';
import {
  AGENT_TOOL_MAX_SCHEMA_DEPTH,
  AGENT_TOOL_MAX_SCHEMA_NODES,
  AGENT_TOOL_MAX_VALUE_DEPTH,
  AGENT_TOOL_MAX_VALUE_NODES,
  type AgentToolJsonSchema,
  type AgentToolJsonType,
  type AgentToolSchemaCheck,
  type AgentToolValidationResult,
  MAX_VALIDATION_ERRORS,
} from './agent-tool-types.ts';

const ALLOWED_SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'title',
  'description',
  'default',
]);

interface SchemaNormalizeState {
  readonly issues: string[];
  nodes: number;
}

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const validateSchemaKeywords = (
  raw: Record<string, unknown>,
  path: string,
  state: SchemaNormalizeState,
): void => {
  for (const [key] of Object.entries(raw)) {
    if (!ALLOWED_SCHEMA_KEYWORDS.has(key)) {
      state.issues.push(`${path}: unsupported JSON Schema keyword '${key}'`);
    }
  }
};

const normalizeSchemaType = (
  rawType: unknown,
  path: string,
  state: SchemaNormalizeState,
): AgentToolJsonType | readonly AgentToolJsonType[] | undefined => {
  if (rawType === undefined) return undefined;
  if (isAgentToolJsonType(rawType)) return rawType;
  if (!Array.isArray(rawType)) {
    state.issues.push(`${path}.type: must be a supported type name or array of names`);
    return undefined;
  }
  if (rawType.length === 0) {
    state.issues.push(`${path}.type: must not be an empty type array`);
    return undefined;
  }
  const types: AgentToolJsonType[] = [];
  for (let i = 0; i < rawType.length; i += 1) {
    const item: unknown = rawType[i];
    if (!isAgentToolJsonType(item)) {
      state.issues.push(`${path}.type: unsupported type '${String(item)}'`);
    } else if (types.includes(item)) {
      state.issues.push(`${path}.type: duplicate type '${item}'`);
    } else {
      types.push(item);
    }
  }
  return types.length > 0 && types.length === rawType.length ? Object.freeze([...types]) : undefined;
};

const normalizeSchemaProperties = (
  rawProperties: unknown,
  path: string,
  depth: number,
  state: SchemaNormalizeState,
): Record<string, AgentToolJsonSchema> | undefined => {
  if (rawProperties === undefined) return undefined;
  if (!isPlainRecord(rawProperties)) {
    state.issues.push(`${path}.properties: must be an object`);
    return undefined;
  }
  const entries: Array<[string, AgentToolJsonSchema]> = [];
  for (const [key, child] of Object.entries(rawProperties)) {
    if (key.trim() === '') {
      state.issues.push(`${path}.properties: property names must be non-empty`);
      continue;
    }
    const normalized = normalizeSchemaNode(child, `${path}.properties.${key}`, depth + 1, state);
    if (normalized !== undefined) entries.push([key, normalized]);
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

const normalizeSchemaRequired = (
  rawRequired: unknown,
  path: string,
  state: SchemaNormalizeState,
): readonly string[] | undefined => {
  if (rawRequired === undefined) return undefined;
  if (!Array.isArray(rawRequired) || !rawRequired.every((item) => typeof item === 'string')) {
    state.issues.push(`${path}.required: must be an array of strings`);
    return undefined;
  }
  if (new Set(rawRequired).size !== rawRequired.length) {
    state.issues.push(`${path}.required: must not contain duplicates`);
    return undefined;
  }
  return Object.freeze([...rawRequired]);
};

const normalizeAdditionalProperties = (
  rawAdditional: unknown,
  path: string,
  depth: number,
  state: SchemaNormalizeState,
): boolean | AgentToolJsonSchema | undefined => {
  if (rawAdditional === undefined) return undefined;
  if (typeof rawAdditional === 'boolean') return rawAdditional;
  return normalizeSchemaNode(rawAdditional, `${path}.additionalProperties`, depth + 1, state);
};

const normalizeSchemaItems = (
  rawItems: unknown,
  path: string,
  depth: number,
  state: SchemaNormalizeState,
): AgentToolJsonSchema | undefined => {
  if (rawItems === undefined) return undefined;
  return normalizeSchemaNode(rawItems, `${path}.items`, depth + 1, state);
};

const normalizeSchemaEnum = (
  rawEnum: unknown,
  path: string,
  state: SchemaNormalizeState,
): readonly unknown[] | undefined => {
  if (rawEnum === undefined) return undefined;
  if (!Array.isArray(rawEnum) || rawEnum.length === 0) {
    state.issues.push(`${path}.enum: must be a non-empty array`);
    return undefined;
  }
  const enumErrors: string[] = [];
  const walk: JsonWalkState = {
    maxDepth: 8,
    maxNodes: 128,
    nodes: 0,
    stack: new Set<object>(),
  };
  for (const item of rawEnum) jsonValueIssues(item, `${path}.enum`, 0, walk, enumErrors);
  if (enumErrors.length > 0) {
    state.issues.push(...enumErrors);
    return undefined;
  }
  return Object.freeze(rawEnum.map((item) => cloneJsonValue(item)));
};

const readNumericKeyword = (
  raw: Record<string, unknown>,
  key: 'minimum' | 'maximum',
  path: string,
  state: SchemaNormalizeState,
): number | undefined => {
  const rawValue = raw[key];
  if (rawValue === undefined) return undefined;
  if (!isFiniteNumber(rawValue)) {
    state.issues.push(`${path}.${key}: must be a finite number`);
    return undefined;
  }
  return rawValue;
};

const normalizeNumericBounds = (
  raw: Record<string, unknown>,
  path: string,
  state: SchemaNormalizeState,
): { readonly minimum?: number; readonly maximum?: number } => {
  const minimum = readNumericKeyword(raw, 'minimum', path, state);
  const maximum = readNumericKeyword(raw, 'maximum', path, state);
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    state.issues.push(`${path}: minimum must not exceed maximum`);
  }
  return {
    ...(minimum !== undefined ? { minimum } : {}),
    ...(maximum !== undefined ? { maximum } : {}),
  };
};

const readLengthKeyword = (
  raw: Record<string, unknown>,
  key: 'minLength' | 'maxLength' | 'minItems' | 'maxItems',
  path: string,
  state: SchemaNormalizeState,
): number | undefined => {
  const rawValue = raw[key];
  if (rawValue === undefined) return undefined;
  if (!isNonNegativeInteger(rawValue)) {
    state.issues.push(`${path}.${key}: must be a non-negative integer`);
    return undefined;
  }
  return rawValue;
};

const normalizeLengthBounds = (
  raw: Record<string, unknown>,
  path: string,
  state: SchemaNormalizeState,
): {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
} => {
  const minLength = readLengthKeyword(raw, 'minLength', path, state);
  const maxLength = readLengthKeyword(raw, 'maxLength', path, state);
  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
    state.issues.push(`${path}: minLength must not exceed maxLength`);
  }
  const minItems = readLengthKeyword(raw, 'minItems', path, state);
  const maxItems = readLengthKeyword(raw, 'maxItems', path, state);
  if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) {
    state.issues.push(`${path}: minItems must not exceed maxItems`);
  }
  return {
    ...(minLength !== undefined ? { minLength } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
    ...(minItems !== undefined ? { minItems } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
  };
};

const normalizeStringAnnotations = (
  raw: Record<string, unknown>,
  path: string,
  state: SchemaNormalizeState,
): { readonly title?: string; readonly description?: string } => {
  const read = (key: 'title' | 'description'): string | undefined => {
    const rawValue = raw[key];
    if (rawValue === undefined) return undefined;
    if (typeof rawValue !== 'string') {
      state.issues.push(`${path}.${key}: must be a string`);
      return undefined;
    }
    return rawValue;
  };
  const title = read('title');
  const description = read('description');
  return {
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
  };
};

const normalizeDefaultValue = (
  raw: Record<string, unknown>,
  path: string,
  state: SchemaNormalizeState,
): { readonly hasDefault: boolean; readonly value: unknown } => {
  if (raw['default'] === undefined) return { hasDefault: false, value: undefined };
  const defaultErrors: string[] = [];
  const walk: JsonWalkState = {
    maxDepth: 8,
    maxNodes: 128,
    nodes: 0,
    stack: new Set<object>(),
  };
  jsonValueIssues(raw['default'], `${path}.default`, 0, walk, defaultErrors);
  if (defaultErrors.length > 0) {
    state.issues.push(...defaultErrors);
    return { hasDefault: false, value: undefined };
  }
  return { hasDefault: true, value: cloneJsonValue(raw['default']) };
};

const prepareSchemaRecord = (
  raw: unknown,
  path: string,
  depth: number,
  state: SchemaNormalizeState,
): Record<string, unknown> | undefined => {
  if (depth > AGENT_TOOL_MAX_SCHEMA_DEPTH) {
    state.issues.push(`${path}: schema exceeds maximum depth (${AGENT_TOOL_MAX_SCHEMA_DEPTH})`);
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    state.issues.push(`${path}: schema must be an object`);
    return undefined;
  }
  state.nodes += 1;
  if (state.nodes > AGENT_TOOL_MAX_SCHEMA_NODES) {
    state.issues.push(`${path}: schema exceeds maximum node count (${AGENT_TOOL_MAX_SCHEMA_NODES})`);
    return undefined;
  }
  return raw;
};

const normalizeSchemaNode = (
  raw: unknown,
  path: string,
  depth: number,
  state: SchemaNormalizeState,
): AgentToolJsonSchema | undefined => {
  const record = prepareSchemaRecord(raw, path, depth, state);
  if (record === undefined) return undefined;

  validateSchemaKeywords(record, path, state);
  const normalizedType = normalizeSchemaType(record['type'], path, state);
  const properties = normalizeSchemaProperties(record['properties'], path, depth, state);
  const required = normalizeSchemaRequired(record['required'], path, state);
  const additionalProperties = normalizeAdditionalProperties(
    record['additionalProperties'],
    path,
    depth,
    state,
  );
  const items = normalizeSchemaItems(record['items'], path, depth, state);
  const enumValues = normalizeSchemaEnum(record['enum'], path, state);
  const numericBounds = normalizeNumericBounds(record, path, state);
  const lengthBounds = normalizeLengthBounds(record, path, state);
  const annotations = normalizeStringAnnotations(record, path, state);
  const defaultValue = normalizeDefaultValue(record, path, state);

  return Object.freeze({
    ...(normalizedType !== undefined ? { type: normalizedType } : {}),
    ...(properties !== undefined ? { properties: Object.freeze(properties) } : {}),
    ...(required !== undefined ? { required } : {}),
    ...(additionalProperties !== undefined ? { additionalProperties } : {}),
    ...(items !== undefined ? { items } : {}),
    ...(enumValues !== undefined ? { enum: enumValues } : {}),
    ...(numericBounds.minimum !== undefined ? { minimum: numericBounds.minimum } : {}),
    ...(numericBounds.maximum !== undefined ? { maximum: numericBounds.maximum } : {}),
    ...(lengthBounds.minLength !== undefined ? { minLength: lengthBounds.minLength } : {}),
    ...(lengthBounds.maxLength !== undefined ? { maxLength: lengthBounds.maxLength } : {}),
    ...(lengthBounds.minItems !== undefined ? { minItems: lengthBounds.minItems } : {}),
    ...(lengthBounds.maxItems !== undefined ? { maxItems: lengthBounds.maxItems } : {}),
    ...(annotations.title !== undefined ? { title: annotations.title } : {}),
    ...(annotations.description !== undefined ? { description: annotations.description } : {}),
    ...(defaultValue.hasDefault ? { default: defaultValue.value } : {}),
  });
};

const normalizeSchemaResult = (
  schema: unknown,
):
  | { readonly ok: true; readonly schema: AgentToolJsonSchema }
  | { readonly ok: false; readonly issues: readonly string[] } => {
  const state: SchemaNormalizeState = { issues: [], nodes: 0 };
  try {
    const normalized = normalizeSchemaNode(schema, '$', 0, state);
    if (state.issues.length > 0 || normalized === undefined) {
      return { ok: false, issues: Object.freeze(state.issues.slice(0, MAX_VALIDATION_ERRORS)) };
    }
    return { ok: true, schema: normalized };
  } catch {
    return { ok: false, issues: ['schema could not be validated safely'] };
  }
};

/** Validate a tool input schema against the supported safe subset. */
export function validateAgentToolSchema(schema: unknown): AgentToolSchemaCheck {
  const result = normalizeSchemaResult(schema);
  return result.ok ? { ok: true, issues: [] } : { ok: false, issues: result.issues };
}

export function normalizeAgentToolSchema(schema: unknown): AgentToolJsonSchema {
  const result = normalizeSchemaResult(schema);
  if (!result.ok) {
    throw new HttpError(
      400,
      'INVALID_AGENT_TOOL_SCHEMA',
      `unsupported agent tool input schema: ${result.issues.join('; ')}`,
    );
  }
  return result.schema;
}

const matchesSchemaType = (type: AgentToolJsonType, value: unknown): boolean => {
  if (type === 'null') return value === null;
  if (type === 'object') return isPlainRecord(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === 'number' && Number.isInteger(value);
};

const validateEnumValue = (
  schema: AgentToolJsonSchema,
  value: unknown,
  path: string,
  errors: string[],
): void => {
  if (schema.enum !== undefined && !schema.enum.some((allowed) => jsonEqual(allowed, value))) {
    errors.push(`${path}: must be one of the allowed enum values`);
  }
};

const validateSchemaType = (
  schema: AgentToolJsonSchema,
  value: unknown,
  path: string,
  errors: string[],
): boolean => {
  if (schema.type === undefined) return true;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.some((type) => matchesSchemaType(type, value))) return true;
  errors.push(`${path}: must be of type ${types.join(' or ')}`);
  return false;
};

const validateStringConstraints = (
  schema: AgentToolJsonSchema,
  value: string,
  path: string,
  errors: string[],
): void => {
  if (schema.minLength !== undefined && value.length < schema.minLength) {
    errors.push(`${path}: must be at least ${schema.minLength} characters`);
  }
  if (schema.maxLength !== undefined && value.length > schema.maxLength) {
    errors.push(`${path}: must be at most ${schema.maxLength} characters`);
  }
};

const validateNumberConstraints = (
  schema: AgentToolJsonSchema,
  value: number,
  path: string,
  errors: string[],
): void => {
  if (schema.minimum !== undefined && value < schema.minimum) {
    errors.push(`${path}: must be at least ${schema.minimum}`);
  }
  if (schema.maximum !== undefined && value > schema.maximum) {
    errors.push(`${path}: must be at most ${schema.maximum}`);
  }
};

const validateArrayConstraints = (
  schema: AgentToolJsonSchema,
  value: readonly unknown[],
  path: string,
  errors: string[],
): void => {
  if (schema.minItems !== undefined && value.length < schema.minItems) {
    errors.push(`${path}: must contain at least ${schema.minItems} items`);
  }
  if (schema.maxItems !== undefined && value.length > schema.maxItems) {
    errors.push(`${path}: must contain at most ${schema.maxItems} items`);
  }
  if (schema.items === undefined) return;
  for (let i = 0; i < value.length; i += 1) {
    validateSchemaValue(schema.items, value[i], `${path}[${i}]`, errors);
    if (errors.length >= MAX_VALIDATION_ERRORS) break;
  }
};

const validateRequiredKeys = (
  schema: AgentToolJsonSchema,
  value: Record<string, unknown>,
  path: string,
  errors: string[],
): void => {
  const required = schema.required;
  if (required === undefined) return;
  for (let i = 0; i < required.length; i += 1) {
    const key = required[i];
    if (key !== undefined && !Object.hasOwn(value, key)) {
      errors.push(`${path}.${key}: is required`);
    }
  }
};

const validateObjectProperties = (
  schema: AgentToolJsonSchema,
  value: Record<string, unknown>,
  path: string,
  errors: string[],
): void => {
  const properties = schema.properties;
  if (properties === undefined) return;
  for (const [key, child] of Object.entries(properties)) {
    if (!Object.hasOwn(value, key)) continue;
    validateSchemaValue(child, value[key], `${path}.${key}`, errors);
    if (errors.length >= MAX_VALIDATION_ERRORS) break;
  }
};

const validateAdditionalProperties = (
  schema: AgentToolJsonSchema,
  value: Record<string, unknown>,
  path: string,
  errors: string[],
): void => {
  const additional = schema.additionalProperties;
  if (additional === undefined || errors.length >= MAX_VALIDATION_ERRORS) return;
  const properties = schema.properties;
  for (const [key, item] of Object.entries(value)) {
    if (properties !== undefined && Object.hasOwn(properties, key)) continue;
    if (additional === false) {
      errors.push(`${path}.${key}: additional properties are not allowed`);
    } else if (typeof additional === 'object') {
      validateSchemaValue(additional, item, `${path}.${key}`, errors);
    }
    if (errors.length >= MAX_VALIDATION_ERRORS) break;
  }
};

const validateSchemaValue = (
  schema: AgentToolJsonSchema,
  value: unknown,
  path: string,
  errors: string[],
): void => {
  if (errors.length >= MAX_VALIDATION_ERRORS) return;
  validateEnumValue(schema, value, path, errors);
  if (!validateSchemaType(schema, value, path, errors)) return;
  if (typeof value === 'string') {
    validateStringConstraints(schema, value, path, errors);
    return;
  }
  if (typeof value === 'number') {
    validateNumberConstraints(schema, value, path, errors);
    return;
  }
  if (Array.isArray(value)) {
    validateArrayConstraints(schema, value, path, errors);
    return;
  }
  if (isPlainRecord(value)) {
    validateRequiredKeys(schema, value, path, errors);
    validateObjectProperties(schema, value, path, errors);
    validateAdditionalProperties(schema, value, path, errors);
  }
};

/**
 * Validate JSON-serializable arguments against a tool's schema. Never throws:
 * unsupported schemas, cycles, non-JSON values, and bound violations all return
 * a structured error list instead of executing dynamic code.
 */
export function validateAgentToolArgs(schema: unknown, args: unknown): AgentToolValidationResult {
  const schemaResult = normalizeSchemaResult(schema);
  if (!schemaResult.ok) {
    return { ok: false, errors: schemaResult.issues };
  }
  const structuralErrors: string[] = [];
  try {
    const walk: JsonWalkState = {
      maxDepth: AGENT_TOOL_MAX_VALUE_DEPTH,
      maxNodes: AGENT_TOOL_MAX_VALUE_NODES,
      nodes: 0,
      stack: new Set<object>(),
    };
    jsonValueIssues(args, 'arguments', 0, walk, structuralErrors);
  } catch {
    return { ok: false, errors: ['arguments could not be validated safely'] };
  }
  if (structuralErrors.length > 0) {
    return { ok: false, errors: Object.freeze(structuralErrors.slice(0, MAX_VALIDATION_ERRORS)) };
  }
  const errors: string[] = [];
  validateSchemaValue(schemaResult.schema, args, 'arguments', errors);
  return errors.length === 0
    ? { ok: true, errors: [] }
    : { ok: false, errors: Object.freeze(errors.slice(0, MAX_VALIDATION_ERRORS)) };
}

/**
 * Declarative JSON-Schema form field descriptors.
 *
 * One table owns each field kind's match precedence, options, initial value,
 * submission parsing, validation, and control shape. `attention/form-card.tsx`
 * is a thin interpreter over the table; a new kind adds one descriptor (or a
 * plugin/test supplies a custom registry with its own descriptor) without
 * editing parser/initial/validation/rendering switches.
 */
import type { ComponentType } from 'react';
import { type SchemaFieldConstraints, validateSchemaValue } from '../lib/form-validation.ts';

export type FieldKind = 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'multi-enum' | 'array';
export type FieldValue = string | boolean | string[];

export interface SchemaField {
  key: string;
  label: string;
  description: string | undefined;
  required: boolean;
  kind: string;
  options: string[];
  defaultValue: unknown;
  placeholder: string | undefined;
  minLength: number | undefined;
  maxLength: number | undefined;
  minimum: number | undefined;
  maximum: number | undefined;
  pattern: string | undefined;
  format: string | undefined;
}

export interface ParsedForm {
  fields: SchemaField[];
}

export interface FieldKindInput {
  readonly raw: Record<string, unknown>;
  readonly declaredType: string | undefined;
  readonly enumValues: readonly string[];
  readonly itemEnum: readonly string[];
}

export type FieldSubmit = { readonly include: true; readonly value: unknown } | { readonly include: false };

export interface FieldRenderProps {
  readonly spec: FieldKindSpec;
  readonly field: SchemaField;
  readonly controlId: string;
  readonly value: FieldValue | undefined;
  readonly disabled: boolean;
  readonly shownError: string | null;
  readonly onChange: (next: FieldValue) => void;
  readonly onBlur: () => void;
}

export type FieldControlSpec =
  | { readonly kind: 'select' }
  | {
      readonly kind: 'input';
      readonly type: string | ((field: SchemaField) => string);
      readonly inputMode?: 'numeric' | 'decimal' | undefined;
      readonly step?: number | undefined;
    }
  | { readonly kind: 'string' }
  | { readonly kind: 'textarea'; readonly placeholder: (field: SchemaField) => string }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'multi-enum' };

export interface FieldKindSpec {
  readonly kind: string;
  /** Human display label for descriptor inspection (schema titles name the field itself). */
  readonly label: string;
  /** Lower precedence matches first; first match wins in `parseForm`. */
  readonly precedence: number;
  readonly matches: (input: FieldKindInput) => boolean;
  readonly options?: (input: FieldKindInput) => readonly string[];
  readonly initialValue: (field: SchemaField) => FieldValue;
  readonly parse: (field: SchemaField, value: FieldValue | undefined) => FieldSubmit;
  readonly validate: (field: SchemaField, value: FieldValue | undefined) => string | null;
  readonly control?: FieldControlSpec;
  /** Custom renderer override; built-ins use `control` through the shared interpreter. */
  readonly render?: ComponentType<FieldRenderProps>;
  readonly focusId?: (controlId: string, field: SchemaField) => string;
}

export interface FieldKindRegistry {
  readonly specs: readonly FieldKindSpec[];
  descriptor(kind: string): FieldKindSpec;
  register(spec: FieldKindSpec): FieldKindRegistry;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled form field kind: ${String(value)}`);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function constraintsFor(field: SchemaField): SchemaFieldConstraints {
  return {
    kind: field.kind as FieldKind,
    required: field.required,
    // A boolean key in JSON Schema `required` means "the key must be present",
    // not "the value must be true" — `false` is a perfectly good answer.
    requireTrueBoolean: false,
    minLength: field.minLength,
    maxLength: field.maxLength,
    minimum: field.minimum,
    maximum: field.maximum,
    pattern: field.pattern,
    format: field.format,
  };
}

function validateBuiltin(field: SchemaField, value: FieldValue | undefined): string | null {
  return validateSchemaValue(constraintsFor(field), value);
}

function defaultStringValue(field: SchemaField): FieldValue {
  return typeof field.defaultValue === 'string' ? field.defaultValue : '';
}

function defaultFieldSubmit(_field: SchemaField, value: FieldValue | undefined): FieldSubmit {
  return typeof value === 'string' && value !== '' ? { include: true, value } : { include: false };
}

function numberInitial(field: SchemaField): FieldValue {
  return typeof field.defaultValue === 'number' && Number.isFinite(field.defaultValue)
    ? String(field.defaultValue)
    : '';
}

function numberSubmit(_field: SchemaField, value: FieldValue | undefined): FieldSubmit {
  if (typeof value !== 'string' || value.trim() === '') return { include: false };
  const parsed = Number(value);
  return { include: true, value: Number.isFinite(parsed) ? parsed : value };
}

/**
 * One declarative table for every built-in form field kind. A new kind adds one
 * descriptor (`match/options/initial/parse/validate/control/focus`) instead of
 * editing switches in parsing, initial state, submission, and rendering.
 */
export const FIELD_KIND_DESCRIPTORS: Readonly<Record<FieldKind, FieldKindSpec>> = {
  enum: {
    kind: 'enum',
    label: 'Select',
    precedence: 10,
    matches: ({ enumValues }) => enumValues.length > 0,
    options: ({ enumValues }) => enumValues,
    initialValue: (field) =>
      typeof field.defaultValue === 'string' && field.options.includes(field.defaultValue)
        ? field.defaultValue
        : '',
    parse: defaultFieldSubmit,
    validate: validateBuiltin,
    control: { kind: 'select' },
  },
  boolean: {
    kind: 'boolean',
    label: 'Toggle',
    precedence: 20,
    matches: ({ declaredType }) => declaredType === 'boolean',
    initialValue: (field) => (typeof field.defaultValue === 'boolean' ? field.defaultValue : false),
    parse: (_field, value) => ({ include: true, value: value === true }),
    validate: validateBuiltin,
    control: { kind: 'boolean' },
  },
  integer: {
    kind: 'integer',
    label: 'Integer',
    precedence: 30,
    matches: ({ declaredType }) => declaredType === 'integer',
    initialValue: numberInitial,
    parse: numberSubmit,
    validate: validateBuiltin,
    control: { kind: 'input', type: 'number', inputMode: 'numeric', step: 1 },
  },
  number: {
    kind: 'number',
    label: 'Number',
    precedence: 40,
    matches: ({ declaredType }) => declaredType === 'number',
    initialValue: numberInitial,
    parse: numberSubmit,
    validate: validateBuiltin,
    control: { kind: 'input', type: 'number', inputMode: 'decimal' },
  },
  'multi-enum': {
    kind: 'multi-enum',
    label: 'Multi-select',
    precedence: 50,
    matches: ({ declaredType, itemEnum }) => declaredType === 'array' && itemEnum.length > 0,
    options: ({ itemEnum }) => itemEnum,
    initialValue: (field) =>
      Array.isArray(field.defaultValue)
        ? field.defaultValue.filter(
            (item): item is string => typeof item === 'string' && field.options.includes(item),
          )
        : [],
    parse: (_field, value) => ({ include: true, value: Array.isArray(value) ? value : [] }),
    validate: validateBuiltin,
    control: { kind: 'multi-enum' },
    focusId: (controlId) => `${controlId}-opt-0`,
  },
  array: {
    kind: 'array',
    label: 'List',
    precedence: 60,
    matches: ({ declaredType }) => declaredType === 'array',
    initialValue: (field) =>
      Array.isArray(field.defaultValue) ? stringList(field.defaultValue).join('\n') : '',
    parse: (_field, value) => ({
      include: true,
      value:
        typeof value === 'string'
          ? value
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line !== '')
          : [],
    }),
    validate: validateBuiltin,
    control: { kind: 'textarea', placeholder: () => 'One item per line' },
  },
  string: {
    kind: 'string',
    label: 'Text',
    precedence: 100,
    matches: () => true,
    initialValue: defaultStringValue,
    parse: defaultFieldSubmit,
    validate: validateBuiltin,
    control: { kind: 'string' },
  },
};

export function createFieldKindRegistry(specs: readonly FieldKindSpec[]): FieldKindRegistry {
  const sorted = [...specs].sort((a, b) => a.precedence - b.precedence);
  const byKind = new Map(sorted.map((spec) => [spec.kind, spec]));
  return {
    specs: sorted,
    descriptor(kind) {
      const spec = byKind.get(kind);
      if (spec === undefined) throw new Error(`Unsupported form field kind: ${kind}`);
      return spec;
    },
    register(spec) {
      return createFieldKindRegistry([...sorted.filter((entry) => entry.kind !== spec.kind), spec]);
    },
  };
}

export const DEFAULT_FIELD_KIND_REGISTRY = createFieldKindRegistry(Object.values(FIELD_KIND_DESCRIPTORS));

export function fieldKindSpec(kind: FieldKind): FieldKindSpec {
  const spec = (FIELD_KIND_DESCRIPTORS as Readonly<Record<string, FieldKindSpec | undefined>>)[kind];
  return spec ?? assertNever(kind as never);
}

/** Read a JSON Schema defensively. Anything unrecognisable returns null → JSON mode. */
export function parseForm(
  schema: unknown,
  registry: FieldKindRegistry = DEFAULT_FIELD_KIND_REGISTRY,
): ParsedForm | null {
  if (schema === null || schema === undefined || typeof schema !== 'object' || Array.isArray(schema)) {
    return null;
  }
  const root = schema as Record<string, unknown>;
  if (root['type'] !== undefined && root['type'] !== 'object') return null;
  const properties = root['properties'];
  if (properties === null || typeof properties !== 'object' || Array.isArray(properties)) return null;

  const required = new Set(stringList(root['required']));
  const fields: SchemaField[] = [];
  for (const [key, value] of Object.entries(properties)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    const raw = value as Record<string, unknown>;
    const label = typeof raw['title'] === 'string' && raw['title'].trim() !== '' ? raw['title'] : key;
    const description = typeof raw['description'] === 'string' ? raw['description'] : undefined;
    const declaredType = typeof raw['type'] === 'string' ? raw['type'] : undefined;
    const enumValues = stringList(raw['enum']);
    const itemsValue = raw['items'];
    const items =
      itemsValue !== null && typeof itemsValue === 'object' && !Array.isArray(itemsValue)
        ? (itemsValue as Record<string, unknown>)
        : undefined;
    const itemEnum = items === undefined ? [] : stringList(items['enum']);
    const examples = Array.isArray(raw['examples']) ? raw['examples'] : undefined;
    const firstExample =
      examples !== undefined && (typeof examples[0] === 'string' || typeof examples[0] === 'number')
        ? `e.g. ${String(examples[0])}`
        : undefined;
    const input: FieldKindInput = { raw, declaredType, enumValues, itemEnum };
    const spec = registry.specs.find((candidate) => candidate.matches(input));
    if (spec === undefined) continue;
    fields.push({
      key,
      label,
      description,
      required: required.has(key),
      kind: spec.kind,
      options: [...(spec.options?.(input) ?? [])],
      defaultValue: raw['default'],
      placeholder: firstExample,
      minLength: finiteNumber(raw['minLength']),
      maxLength: finiteNumber(raw['maxLength']),
      minimum: finiteNumber(raw['minimum']),
      maximum: finiteNumber(raw['maximum']),
      pattern: typeof raw['pattern'] === 'string' ? raw['pattern'] : undefined,
      format: typeof raw['format'] === 'string' ? raw['format'] : undefined,
    });
  }
  return fields.length === 0 ? null : { fields };
}

export function toSubmittedValues(
  fields: readonly SchemaField[],
  values: Record<string, FieldValue>,
  registry: FieldKindRegistry,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const submitted = registry.descriptor(field.kind).parse(field, values[field.key]);
    if (submitted.include) out[field.key] = submitted.value;
  }
  return out;
}

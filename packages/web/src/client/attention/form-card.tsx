/**
 * `form` — a structured elicitation. `request.schema` is a JSON Schema the agent
 * supplied, i.e. untrusted machine data.
 *
 * Two modes, and neither is allowed to render nothing:
 *
 *   - the schema is a recognisable `{ type: 'object', properties }` → draw one
 *     control per property (string / number / integer / boolean / enum / array);
 *   - anything else → a single "values as JSON" field, so a person can still
 *     submit and `submitted` stays reachable.
 *
 * Every `title`/`description` inside the schema is agent-supplied text and is
 * rendered as a text node.
 */

// biome-ignore-all lint/a11y/noNoninteractiveTabindex: scrollable pre regions are keyboard reachable
import {
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Field,
  Input,
  Kbd,
  Label,
  Select,
  SelectItem,
  Switch,
  Textarea,
  useFieldControl,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight } from '@phosphor-icons/react';
import { type FormEvent, type KeyboardEvent, type RefObject, useId, useRef, useState } from 'react';
import {
  type SchemaFieldConstraints,
  shouldShowFieldError,
  validateJsonInput,
  validateSchemaValue,
} from '../lib/form-validation.ts';
import { modKeyLabel } from '../lib/platform.ts';
import { useFieldFocus } from '../lib/use-field-focus.ts';
import { canOffer } from './capabilities.ts';
import {
  AttentionActionFooter,
  AttentionFrame,
  CardLifecycleFooter,
  type KindCardProps,
  SafeText,
  standardDecisions,
} from './card-shell.tsx';

type FieldKind = 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'multi-enum' | 'array';

interface SchemaField {
  key: string;
  label: string;
  description: string | undefined;
  required: boolean;
  kind: FieldKind;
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

interface ParsedForm {
  fields: SchemaField[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Read a JSON Schema defensively. Anything unrecognisable returns null → JSON mode. */
function parseForm(schema: unknown): ParsedForm | null {
  if (!isRecord(schema)) return null;
  if (schema['type'] !== undefined && schema['type'] !== 'object') return null;
  const properties = schema['properties'];
  if (!isRecord(properties)) return null;

  const required = new Set(stringList(schema['required']));
  const fields: SchemaField[] = [];

  for (const [key, raw] of Object.entries(properties)) {
    if (!isRecord(raw)) continue;
    const label = typeof raw['title'] === 'string' && raw['title'].trim() !== '' ? raw['title'] : key;
    const description = typeof raw['description'] === 'string' ? raw['description'] : undefined;
    const declaredType = typeof raw['type'] === 'string' ? raw['type'] : undefined;
    const enumValues = stringList(raw['enum']);
    const items = isRecord(raw['items']) ? raw['items'] : undefined;
    const itemEnum = items === undefined ? [] : stringList(items['enum']);
    const examples = Array.isArray(raw['examples']) ? raw['examples'] : undefined;
    const firstExample =
      examples !== undefined && (typeof examples[0] === 'string' || typeof examples[0] === 'number')
        ? `e.g. ${String(examples[0])}`
        : undefined;

    let kind: FieldKind;
    let options: string[] = [];
    if (enumValues.length > 0) {
      kind = 'enum';
      options = enumValues;
    } else if (declaredType === 'boolean') {
      kind = 'boolean';
    } else if (declaredType === 'integer') {
      kind = 'integer';
    } else if (declaredType === 'number') {
      kind = 'number';
    } else if (declaredType === 'array' && itemEnum.length > 0) {
      kind = 'multi-enum';
      options = itemEnum;
    } else if (declaredType === 'array') {
      kind = 'array';
    } else {
      kind = 'string';
    }

    fields.push({
      key,
      label,
      description,
      required: required.has(key),
      kind,
      options,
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

type FieldValue = string | boolean | string[];

function initialValue(field: SchemaField): FieldValue {
  switch (field.kind) {
    case 'boolean':
      return typeof field.defaultValue === 'boolean' ? field.defaultValue : false;
    case 'multi-enum':
      return Array.isArray(field.defaultValue)
        ? field.defaultValue.filter(
            (item): item is string => typeof item === 'string' && field.options.includes(item),
          )
        : [];
    case 'array':
      return Array.isArray(field.defaultValue) ? stringList(field.defaultValue).join('\n') : '';
    case 'number':
    case 'integer':
      return typeof field.defaultValue === 'number' && Number.isFinite(field.defaultValue)
        ? String(field.defaultValue)
        : '';
    case 'enum':
      return typeof field.defaultValue === 'string' && field.options.includes(field.defaultValue)
        ? field.defaultValue
        : '';
    default:
      return typeof field.defaultValue === 'string' ? field.defaultValue : '';
  }
}

function constraintsFor(field: SchemaField): SchemaFieldConstraints {
  return {
    kind: field.kind,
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

function toSubmitted(
  fields: readonly SchemaField[],
  values: Record<string, FieldValue>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.key];
    switch (field.kind) {
      case 'boolean':
        out[field.key] = value === true;
        break;
      case 'number':
      case 'integer': {
        if (typeof value === 'string' && value.trim() !== '') {
          const parsed = Number(value);
          out[field.key] = Number.isFinite(parsed) ? parsed : value;
        }
        break;
      }
      case 'multi-enum':
        out[field.key] = Array.isArray(value) ? value : [];
        break;
      case 'array':
        out[field.key] =
          typeof value === 'string'
            ? value
                .split('\n')
                .map((line) => line.trim())
                .filter((line) => line !== '')
            : [];
        break;
      default:
        if (typeof value === 'string' && value !== '') out[field.key] = value;
    }
  }
  return out;
}

function inputTypeForField(field: SchemaField): string {
  if (field.kind === 'number' || field.kind === 'integer') return 'number';
  if (field.format === 'email') return 'email';
  if (field.format === 'uri' || field.format === 'url') return 'url';
  if (field.format === 'password') return 'password';
  return 'text';
}

function usesSingleLineInput(field: SchemaField): boolean {
  if (field.kind === 'number' || field.kind === 'integer') return true;
  if (field.kind !== 'string') return false;
  if (field.format === 'textarea') return false;
  // Ordinary strings are single-line inputs (like `SchemaSettingsForm`);
  // only a long-form field earns a textarea.
  return !(field.maxLength !== undefined && field.maxLength > 160);
}

function FieldControl({
  controlId,
  field,
  value,
  disabled,
  invalid,
  onChange,
  onBlur,
}: {
  controlId: string;
  field: SchemaField;
  value: FieldValue | undefined;
  disabled: boolean;
  invalid: boolean;
  onChange: (next: FieldValue) => void;
  onBlur: () => void;
}) {
  const fieldControl = useFieldControl();
  const ariaInvalid = fieldControl?.['aria-invalid'] ?? (invalid ? true : undefined);
  const ariaDescribedBy = fieldControl?.['aria-describedby'];

  if (field.kind === 'enum') {
    return (
      <Select
        id={controlId}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        required={field.required}
        placeholder="Select an option…"
        aria-label={field.label}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        onValueChange={(next) => {
          onChange(next);
          onBlur();
        }}
      >
        {field.options.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </Select>
    );
  }

  if (field.kind === 'number' || field.kind === 'integer' || usesSingleLineInput(field)) {
    return (
      <Input
        id={controlId}
        type={inputTypeForField(field)}
        inputMode={field.kind === 'integer' ? 'numeric' : field.kind === 'number' ? 'decimal' : undefined}
        step={field.kind === 'integer' ? 1 : undefined}
        min={field.minimum}
        max={field.maximum}
        minLength={field.minLength}
        maxLength={field.maxLength}
        required={field.required}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        placeholder={field.placeholder}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    );
  }

  return (
    <Textarea
      id={controlId}
      value={typeof value === 'string' ? value : ''}
      aria-describedby={ariaDescribedBy}
      disabled={disabled}
      required={field.required}
      aria-invalid={ariaInvalid}
      placeholder={field.kind === 'array' ? 'One item per line' : (field.placeholder ?? '')}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
    />
  );
}

/** A starting JSON document for the raw fallback: a schema example/default if the harness sent one, else `{}`. */
export function initialRawJson(schema: unknown): string {
  if (isRecord(schema)) {
    if (isRecord(schema['default'])) return JSON.stringify(schema['default'], null, 2);
    const examples = schema['examples'];
    if (Array.isArray(examples) && isRecord(examples[0])) return JSON.stringify(examples[0], null, 2);
  }
  return '{\n  \n}';
}

function schemaTextOf(schema: unknown): string | null {
  if (schema === undefined) return null;
  try {
    return JSON.stringify(schema, null, 2) ?? null;
  } catch {
    return String(schema);
  }
}

function RawJsonControl({
  raw,
  onRawChange,
  onRawBlur,
  rawTouched,
  attempted,
  rawJsonError,
  formRef,
  busy,
  canSubmit,
}: {
  raw: string;
  onRawChange: (value: string) => void;
  onRawBlur: () => void;
  rawTouched: boolean;
  attempted: boolean;
  rawJsonError: string | null;
  formRef: RefObject<HTMLFormElement | null>;
  busy: boolean;
  canSubmit: boolean;
}) {
  const fieldControl = useFieldControl();
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1 text-ui-2xs text-muted-foreground">
          <Kbd>{`${modKeyLabel()}↵`}</Kbd>
          <span>to submit</span>
        </span>
        <span className="flex items-center gap-1.5">
          {rawTouched || attempted ? (
            <Badge
              variant={rawJsonError === null ? 'success-subtle' : 'destructive-subtle'}
              size="sm"
              className="shrink-0"
            >
              {rawJsonError === null ? 'Valid JSON' : 'Invalid JSON'}
            </Badge>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy || !canSubmit || rawJsonError !== null}
            className="touch-or-compact:min-h-10"
            onClick={() => {
              try {
                onRawChange(JSON.stringify(JSON.parse(raw), null, 2));
              } catch {
                // The validity pill already says why Format is unavailable.
              }
            }}
          >
            Format
          </Button>
        </span>
      </div>
      <Textarea
        id={fieldControl?.id}
        aria-describedby={fieldControl?.['aria-describedby']}
        aria-invalid={rawJsonError !== null ? true : undefined}
        aria-required={fieldControl?.['aria-required']}
        variant="mono"
        value={raw}
        required
        onChange={(event) => onRawChange(event.target.value)}
        onBlur={onRawBlur}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            formRef.current?.requestSubmit();
          }
        }}
        placeholder='{ "field": "value" }'
        disabled={busy || !canSubmit}
      />
    </div>
  );
}

export function FormCard({ request, gates, answer, busy }: KindCardProps) {
  const parsed = parseForm(request.schema);
  const canSubmit = canOffer(gates, 'submitted');
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const focusField = useFieldFocus(formRef);

  const [values, setValues] = useState<Record<string, FieldValue>>(() => {
    const initial: Record<string, FieldValue> = {};
    for (const field of parsed?.fields ?? []) initial[field.key] = initialValue(field);
    return initial;
  });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [attempted, setAttempted] = useState(false);

  const [raw, setRaw] = useState(() => initialRawJson(request.schema));
  const [rawTouched, setRawTouched] = useState(false);

  const fieldErrors = new Map<string, string | null>();
  if (parsed !== null) {
    for (const field of parsed.fields) {
      fieldErrors.set(field.key, validateSchemaValue(constraintsFor(field), values[field.key]));
    }
  }

  const rawJsonError = parsed === null ? validateJsonInput(raw, 'object', 'Form values') : null;
  const visibleJsonError = shouldShowFieldError(rawTouched, attempted, rawJsonError);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!canSubmit || busy) return;
    setAttempted(true);

    if (parsed === null) {
      if (rawJsonError !== null) {
        focusField(`${formId}-json`);
        return;
      }
      const parsedJson = JSON.parse(raw) as Record<string, unknown>;
      answer({ kind: 'submitted', values: parsedJson });
      return;
    }

    const firstInvalid = parsed.fields.find((field) => fieldErrors.get(field.key) !== null);
    if (firstInvalid !== undefined) {
      focusField(
        firstInvalid.kind === 'multi-enum'
          ? `${formId}-${firstInvalid.key}-opt-0`
          : `${formId}-${firstInvalid.key}`,
      );
      return;
    }

    answer({ kind: 'submitted', values: toSubmitted(parsed.fields, values) });
  };

  return (
    <AttentionFrame request={request}>
      <form ref={formRef} noValidate onSubmit={handleSubmit} className="space-y-3">
        {parsed === null ? (
          <div className="space-y-2">
            {schemaTextOf(request.schema) === null ? null : (
              <Collapsible className="text-ui-2xs text-muted-foreground">
                <CollapsibleTrigger
                  variant="subtle"
                  className="group/trig inline-flex items-center gap-1 px-1 text-ui-2xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
                >
                  <CaretRight
                    size={11}
                    className="shrink-0 opacity-60 transition-transform group-data-[state=open]/trig:rotate-90"
                    aria-hidden="true"
                  />
                  <span>View expected schema</span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-1.5 space-y-1 rounded-md border border-border/70 bg-code p-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ui-2xs text-muted-foreground">Expected schema</span>
                      <CopyButton
                        text={schemaTextOf(request.schema) ?? ''}
                        label="Copy expected schema"
                        className="shrink-0"
                      />
                    </div>
                    <pre
                      data-untrusted="text"
                      data-no-swipe="true"
                      tabIndex={0}
                      className="max-h-48 overflow-auto overscroll-contain font-mono text-ui-2xs whitespace-pre-wrap [overflow-wrap:anywhere]"
                    >
                      {schemaTextOf(request.schema)}
                    </pre>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}
            <Field
              label="JSON payload"
              htmlFor={`${formId}-json`}
              required
              hint="This schema cannot be drawn as controls directly. Enter a valid JSON object matching the expected fields."
              error={visibleJsonError}
            >
              <RawJsonControl
                raw={raw}
                onRawChange={setRaw}
                onRawBlur={() => setRawTouched(true)}
                rawTouched={rawTouched}
                attempted={attempted}
                rawJsonError={rawJsonError}
                formRef={formRef}
                busy={busy}
                canSubmit={canSubmit}
              />
            </Field>
          </div>
        ) : (
          <div className="space-y-3">
            {parsed.fields.map((field) => {
              const controlId = `${formId}-${field.key}`;
              const rawError = fieldErrors.get(field.key) ?? null;
              const shownError = shouldShowFieldError(touched[field.key] === true, attempted, rawError);
              const markTouched = (): void =>
                setTouched((prev) => (prev[field.key] ? prev : { ...prev, [field.key]: true }));
              const updateValue = (next: FieldValue): void =>
                setValues((previous) => ({ ...previous, [field.key]: next }));

              if (field.kind === 'boolean') {
                const descId =
                  field.description !== undefined || shownError !== null ? `${controlId}-desc` : undefined;
                return (
                  <div key={field.key} className="space-y-1">
                    <div className="flex items-start justify-between gap-3 rounded-lg border border-border/70 bg-background/50 px-3 py-2.5">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <Label htmlFor={controlId} className="cursor-pointer text-ui-sm font-medium">
                          {field.label}
                          {field.required ? (
                            <span aria-hidden="true" className="ml-1 text-destructive">
                              *
                            </span>
                          ) : null}
                        </Label>
                        {field.description === undefined ? null : (
                          <SafeText id={shownError === null ? descId : undefined} className="text-ui-xs">
                            {field.description}
                          </SafeText>
                        )}
                      </div>
                      <Switch
                        id={controlId}
                        checked={values[field.key] === true}
                        disabled={busy || !canSubmit}
                        aria-invalid={shownError !== null ? true : undefined}
                        aria-describedby={descId}
                        aria-required={field.required || undefined}
                        aria-label={field.label}
                        className="mt-0.5 shrink-0"
                        onCheckedChange={(checked) => {
                          updateValue(checked);
                          markTouched();
                        }}
                      />
                    </div>
                    {shownError === null ? null : (
                      <p id={descId} role="alert" className="text-ui-xs text-destructive">
                        {shownError}
                      </p>
                    )}
                  </div>
                );
              }

              if (field.kind === 'multi-enum') {
                const selected = Array.isArray(values[field.key]) ? (values[field.key] as string[]) : [];
                const labelId = `${controlId}-label`;
                const errorId = shownError === null ? undefined : `${controlId}-error`;
                return (
                  <fieldset
                    key={field.key}
                    aria-labelledby={labelId}
                    aria-describedby={errorId}
                    className="m-0 space-y-1.5 border-0 p-0"
                  >
                    <div id={labelId} className="flex items-center gap-1 text-ui-sm font-medium">
                      <span>{field.label}</span>
                      {field.required ? (
                        <span aria-hidden="true" className="text-destructive">
                          *
                        </span>
                      ) : null}
                    </div>
                    {field.description === undefined ? null : <SafeText>{field.description}</SafeText>}
                    <div className="space-y-1.5">
                      {field.options.map((option, idx) => {
                        const isChecked = selected.includes(option);
                        const optionId = `${controlId}-opt-${idx}`;
                        return (
                          <Label
                            key={option}
                            htmlFor={optionId}
                            className={cn(
                              'flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 font-normal transition-[color,background-color,border-color] duration-(--duration-fast) coarse:min-h-11',
                              isChecked
                                ? 'border-foreground/25 bg-accent/65'
                                : 'border-control-border bg-control hover:border-control-border-hover hover:bg-control-hover',
                            )}
                          >
                            <Checkbox
                              id={optionId}
                              checked={isChecked}
                              disabled={busy || !canSubmit}
                              aria-invalid={shownError !== null ? true : undefined}
                              onCheckedChange={(checked) => {
                                updateValue(
                                  checked
                                    ? [...selected, option]
                                    : selected.filter((item) => item !== option),
                                );
                                markTouched();
                              }}
                            />
                            <span className="text-ui-sm [overflow-wrap:anywhere]">{option}</span>
                          </Label>
                        );
                      })}
                    </div>
                    {shownError === null ? null : (
                      <p id={errorId} role="alert" className="text-ui-xs text-destructive">
                        {shownError}
                      </p>
                    )}
                  </fieldset>
                );
              }

              return (
                <Field
                  key={field.key}
                  label={field.label}
                  htmlFor={controlId}
                  required={field.required}
                  hint={field.description}
                  error={shownError}
                >
                  <FieldControl
                    controlId={controlId}
                    field={field}
                    value={values[field.key]}
                    disabled={busy || !canSubmit}
                    invalid={shownError !== null}
                    onChange={updateValue}
                    onBlur={markTouched}
                  />
                </Field>
              );
            })}
          </div>
        )}

        <AttentionActionFooter
          request={request}
          gates={gates}
          answer={answer}
          busy={busy}
          specs={standardDecisions(request)}
          leading={
            canSubmit ? (
              <Button type="submit" size="sm" disabled={busy} className="touch-or-compact:min-h-10">
                Submit form
              </Button>
            ) : (
              <p className="text-ui-xs text-muted-foreground">
                This harness does not accept form submissions, so they are not offered.
              </p>
            )
          }
        />
      </form>
      <CardLifecycleFooter request={request} now={Date.now()} />
    </AttentionFrame>
  );
}

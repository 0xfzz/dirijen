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
  defineSurface,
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
import {
  type ComponentType,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useId,
  useRef,
  useState,
} from 'react';
import {
  DEFAULT_FIELD_KIND_REGISTRY,
  type FieldControlSpec,
  type FieldKindRegistry,
  type FieldRenderProps,
  type FieldValue,
  parseForm,
  type SchemaField,
  toSubmittedValues,
} from '../display/form-field-descriptors.ts';
import { FormValuesSchema, parseJsonWith } from '../lib/boundary-schemas.ts';
import { shouldShowFieldError, validateJsonInput } from '../lib/form-validation.ts';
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

export type {
  FieldControlSpec,
  FieldKind,
  FieldKindRegistry,
  FieldKindSpec,
  FieldRenderProps,
  FieldSubmit,
  ParsedForm,
  SchemaField,
} from '../display/form-field-descriptors.ts';
export {
  createFieldKindRegistry,
  DEFAULT_FIELD_KIND_REGISTRY,
  FIELD_KIND_DESCRIPTORS,
  fieldKindSpec,
  parseForm,
} from '../display/form-field-descriptors.ts';

type StandardControl = Extract<
  FieldControlSpec,
  { readonly kind: 'select' | 'input' | 'string' | 'textarea' }
>;

function assertNever(value: never): never {
  throw new Error(`Unhandled form control: ${String(value)}`);
}

function StandardField({
  field,
  controlId,
  shownError,
  children,
}: Pick<FieldRenderProps, 'field' | 'controlId' | 'shownError'> & { readonly children: ReactNode }) {
  return (
    <Field
      label={field.label}
      htmlFor={controlId}
      required={field.required}
      hint={field.description}
      error={shownError}
    >
      {children}
    </Field>
  );
}

function stringInputType(field: SchemaField): string {
  if (field.format === 'email') return 'email';
  if (field.format === 'uri' || field.format === 'url') return 'url';
  if (field.format === 'password') return 'password';
  return 'text';
}

function FieldControl({
  control,
  field,
  controlId,
  value,
  disabled,
  shownError,
  onChange,
  onBlur,
}: FieldRenderProps & { readonly control: StandardControl }) {
  const fieldControl = useFieldControl();
  const ariaInvalid = fieldControl?.['aria-invalid'] ?? (shownError !== null ? true : undefined);
  const ariaDescribedBy = fieldControl?.['aria-describedby'];
  const textValue = typeof value === 'string' ? value : '';
  switch (control.kind) {
    case 'select':
      return (
        <Select
          id={controlId}
          value={textValue}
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
    case 'input':
      return (
        <Input
          id={controlId}
          type={typeof control.type === 'function' ? control.type(field) : control.type}
          inputMode={control.inputMode}
          step={control.step}
          min={field.minimum}
          max={field.maximum}
          minLength={field.minLength}
          maxLength={field.maxLength}
          required={field.required}
          value={textValue}
          disabled={disabled}
          placeholder={field.placeholder}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
      );
    case 'string':
      if (field.format === 'textarea' || (field.maxLength !== undefined && field.maxLength > 160)) {
        return (
          <Textarea
            id={controlId}
            value={textValue}
            aria-describedby={ariaDescribedBy}
            disabled={disabled}
            required={field.required}
            aria-invalid={ariaInvalid}
            placeholder={field.placeholder ?? ''}
            onChange={(event) => onChange(event.target.value)}
            onBlur={onBlur}
          />
        );
      }
      return (
        <Input
          id={controlId}
          type={stringInputType(field)}
          min={field.minimum}
          max={field.maximum}
          minLength={field.minLength}
          maxLength={field.maxLength}
          required={field.required}
          value={textValue}
          disabled={disabled}
          placeholder={field.placeholder}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
      );
    case 'textarea':
      return (
        <Textarea
          id={controlId}
          value={textValue}
          aria-describedby={ariaDescribedBy}
          disabled={disabled}
          required={field.required}
          aria-invalid={ariaInvalid}
          placeholder={control.placeholder(field)}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
      );
    default:
      return assertNever(control);
  }
}

function BooleanField({ field, controlId, value, disabled, shownError, onChange, onBlur }: FieldRenderProps) {
  const hintId = field.description !== undefined ? `${controlId}-hint` : undefined;
  const errorId = shownError !== null ? `${controlId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="space-y-1">
      <div className="flex items-start justify-between gap-3 rounded-lg bg-muted/35 px-3 py-2.5">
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
            <SafeText id={hintId} className="text-ui-xs">
              {field.description}
            </SafeText>
          )}
        </div>
        <Switch
          id={controlId}
          checked={value === true}
          disabled={disabled}
          aria-invalid={shownError !== null ? true : undefined}
          aria-describedby={describedBy}
          aria-required={field.required || undefined}
          aria-label={field.label}
          className="mt-0.5 shrink-0"
          onCheckedChange={(checked) => {
            onChange(checked);
            onBlur();
          }}
        />
      </div>
      {shownError === null ? null : (
        <p id={errorId} role="alert" className="text-ui-xs text-destructive">
          {shownError}
        </p>
      )}
    </div>
  );
}

function MultiEnumField({
  field,
  controlId,
  value,
  disabled,
  shownError,
  onChange,
  onBlur,
}: FieldRenderProps) {
  const selected = Array.isArray(value) ? (value as string[]) : [];
  const labelId = `${controlId}-label`;
  const errorId = shownError === null ? undefined : `${controlId}-error`;
  return (
    <fieldset aria-labelledby={labelId} aria-describedby={errorId} className="m-0 space-y-1.5 border-0 p-0">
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
                'flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 font-normal transition-[color,background-color] duration-(--duration-fast) coarse:min-h-11',
                isChecked ? 'bg-accent/65' : 'hover:bg-muted/40',
              )}
            >
              <Checkbox
                id={optionId}
                checked={isChecked}
                disabled={disabled}
                aria-invalid={shownError !== null ? true : undefined}
                onCheckedChange={(checked) => {
                  onChange(checked ? [...selected, option] : selected.filter((item) => item !== option));
                  onBlur();
                }}
              />
              <span className="text-ui-sm wrap-anywhere">{option}</span>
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

/** Default descriptor interpreter: control shape selects the layout; no per-kind switches. */
function FieldKindField(props: FieldRenderProps) {
  const control = props.spec.control;
  if (control === undefined) {
    throw new Error(`Field kind "${props.spec.kind}" has no control descriptor or renderer`);
  }
  switch (control.kind) {
    case 'boolean':
      return <BooleanField {...props} />;
    case 'multi-enum':
      return <MultiEnumField {...props} />;
    case 'select':
    case 'input':
    case 'string':
    case 'textarea':
      return (
        <StandardField {...props}>
          <FieldControl {...props} control={control} />
        </StandardField>
      );
    default:
      return assertNever(control);
  }
}

/** A starting JSON document for the raw fallback: a schema example/default if the harness sent one, else `{}`. */
export function initialRawJson(schema: unknown): string {
  if (schema !== null && typeof schema === 'object' && !Array.isArray(schema)) {
    const root = schema as Record<string, unknown>;
    const defaultVal = root['default'];
    if (defaultVal !== null && typeof defaultVal === 'object' && !Array.isArray(defaultVal)) {
      return JSON.stringify(defaultVal, null, 2);
    }
    const examples = root['examples'];
    if (
      Array.isArray(examples) &&
      examples[0] !== null &&
      typeof examples[0] === 'object' &&
      !Array.isArray(examples[0])
    ) {
      return JSON.stringify(examples[0], null, 2);
    }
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
        <span className="flex items-center gap-1 text-ui-xs text-muted-foreground">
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
            size="sm"
            responsiveTouch
            disabled={busy || !canSubmit || rawJsonError !== null}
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
        spellCheck={false}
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

export const FormCard = defineSurface('attention.card.form', FormCardView);

function FormCardView({
  request,
  gates,
  answer,
  busy,
  fieldRegistry = DEFAULT_FIELD_KIND_REGISTRY,
}: KindCardProps & { readonly fieldRegistry?: FieldKindRegistry }) {
  const registry = fieldRegistry;
  const parsed = parseForm(request.schema, registry);
  const canSubmit = canOffer(gates, 'submitted');
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const focusField = useFieldFocus(formRef);

  const [values, setValues] = useState<Record<string, FieldValue>>(() => {
    const initial: Record<string, FieldValue> = {};
    for (const field of parsed?.fields ?? []) {
      initial[field.key] = registry.descriptor(field.kind).initialValue(field);
    }
    return initial;
  });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [attempted, setAttempted] = useState(false);
  const [raw, setRaw] = useState(() => initialRawJson(request.schema));
  const [rawTouched, setRawTouched] = useState(false);

  const fieldErrors = new Map<string, string | null>();
  if (parsed !== null) {
    for (const field of parsed.fields) {
      fieldErrors.set(field.key, registry.descriptor(field.kind).validate(field, values[field.key]));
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
      const parsedJson = parseJsonWith(raw, FormValuesSchema);
      if (parsedJson !== null) answer({ kind: 'submitted', values: parsedJson });
      return;
    }

    const firstInvalid = parsed.fields.find((field) => fieldErrors.get(field.key) !== null);
    if (firstInvalid !== undefined) {
      const controlId = `${formId}-${firstInvalid.key}`;
      const descriptor = registry.descriptor(firstInvalid.kind);
      focusField(descriptor.focusId?.(controlId, firstInvalid) ?? controlId);
      return;
    }

    answer({ kind: 'submitted', values: toSubmittedValues(parsed.fields, values, registry) });
  };

  return (
    <AttentionFrame request={request}>
      <form ref={formRef} noValidate onSubmit={handleSubmit} className="space-y-3">
        {parsed === null ? (
          <div className="space-y-2">
            {schemaTextOf(request.schema) === null ? null : (
              <Collapsible className="text-ui-xs text-muted-foreground">
                <CollapsibleTrigger
                  variant="subtle"
                  className="group/trig inline-flex items-center gap-1 px-1 text-ui-xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
                >
                  <CaretRight
                    size={11}
                    className="shrink-0 opacity-60 transition-transform group-data-[state=open]/trig:rotate-90"
                    aria-hidden="true"
                  />
                  <span>View expected schema</span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-1.5 space-y-1 rounded-md bg-code p-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ui-xs text-muted-foreground">Expected schema</span>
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
                      className="max-h-48 overflow-auto overscroll-contain type-code whitespace-pre-wrap wrap-anywhere"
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
              const descriptor = registry.descriptor(field.kind);
              const FieldRenderer: ComponentType<FieldRenderProps> = descriptor.render ?? FieldKindField;
              return (
                <FieldRenderer
                  key={field.key}
                  spec={descriptor}
                  field={field}
                  controlId={controlId}
                  value={values[field.key]}
                  disabled={busy || !canSubmit}
                  shownError={shownError}
                  onChange={(next) => setValues((previous) => ({ ...previous, [field.key]: next }))}
                  onBlur={() =>
                    setTouched((prev) => (prev[field.key] ? prev : { ...prev, [field.key]: true }))
                  }
                />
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
              <Button type="submit" size="sm" responsiveTouch disabled={busy}>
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
      <CardLifecycleFooter request={request} />
    </AttentionFrame>
  );
}

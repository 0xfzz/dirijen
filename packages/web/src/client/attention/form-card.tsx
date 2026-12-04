/**
 * `form` — a structured elicitation. `request.schema` is a JSON Schema the agent
 * supplied, i.e. untrusted machine data.
 *
 * Two modes, and neither is allowed to render nothing:
 *
 *   - the schema is a recognisable `{ type: 'object', properties }` → draw one
 *     control per property (string / number / boolean / enum / array);
 *   - anything else → a single "values as JSON" field, so a person can still
 *     submit and `submitted` stays reachable.
 *
 * Every `title`/`description` inside the schema is agent-supplied text and is
 * rendered as a text node.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { canOffer } from './capabilities.ts';
import {
  AttentionFrame,
  CardLifecycleFooter,
  DecisionControls,
  type KindCardProps,
  SafeText,
  standardDecisions,
} from './card-shell.tsx';

type FieldKind = 'string' | 'number' | 'boolean' | 'enum' | 'multi-enum' | 'array';

interface Field {
  key: string;
  label: string;
  description: string | undefined;
  required: boolean;
  kind: FieldKind;
  options: string[];
}

interface ParsedForm {
  fields: Field[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** Read a JSON Schema defensively. Anything unrecognisable returns null → JSON mode. */
function parseForm(schema: unknown): ParsedForm | null {
  if (!isRecord(schema)) return null;
  if (schema.type !== undefined && schema.type !== 'object') return null;
  const properties = schema.properties;
  if (!isRecord(properties)) return null;

  const required = new Set(stringList(schema.required));
  const fields: Field[] = [];

  for (const [key, raw] of Object.entries(properties)) {
    if (!isRecord(raw)) continue;
    const label = typeof raw.title === 'string' && raw.title.trim() !== '' ? raw.title : key;
    const description = typeof raw.description === 'string' ? raw.description : undefined;
    const declaredType = typeof raw.type === 'string' ? raw.type : undefined;
    const enumValues = stringList(raw.enum);
    const items = isRecord(raw.items) ? raw.items : undefined;
    const itemEnum = items === undefined ? [] : stringList(items.enum);

    let kind: FieldKind;
    let options: string[] = [];
    if (enumValues.length > 0) {
      kind = 'enum';
      options = enumValues;
    } else if (declaredType === 'boolean') {
      kind = 'boolean';
    } else if (declaredType === 'number' || declaredType === 'integer') {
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
    });
  }

  return fields.length === 0 ? null : { fields };
}

type FieldValue = string | boolean | string[];

function initialValue(field: Field): FieldValue {
  switch (field.kind) {
    case 'boolean':
      return false;
    case 'multi-enum':
      return [];
    default:
      return '';
  }
}

function isEmpty(field: Field, value: FieldValue | undefined): boolean {
  if (value === undefined) return true;
  if (field.kind === 'boolean') return value !== true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value !== 'string' || value.trim() === '';
}

function toSubmitted(fields: readonly Field[], values: Record<string, FieldValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.key];
    switch (field.kind) {
      case 'boolean':
        out[field.key] = value === true;
        break;
      case 'number': {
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

function FieldControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: Field;
  value: FieldValue | undefined;
  disabled: boolean;
  onChange: (next: FieldValue) => void;
}) {
  if (field.kind === 'boolean') {
    return (
      <Label className="flex items-center gap-2 font-normal">
        <Checkbox
          checked={value === true}
          disabled={disabled}
          aria-label={field.label}
          onCheckedChange={(checked) => onChange(checked)}
        />
        <span className="text-ui-sm">{field.label}</span>
      </Label>
    );
  }

  if (field.kind === 'enum') {
    return (
      <Select
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        aria-label={field.label}
        onValueChange={onChange}
      >
        <SelectItem value="">(choose…)</SelectItem>
        {field.options.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </Select>
    );
  }

  if (field.kind === 'multi-enum') {
    const selected = Array.isArray(value) ? value : [];
    return (
      <div className="space-y-1.5">
        {field.options.map((option) => {
          const isChecked = selected.includes(option);
          return (
            <Label
              key={option}
              className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-background/50 px-2.5 py-2 font-normal transition-colors hover:bg-accent/35"
            >
              <Checkbox
                checked={isChecked}
                disabled={disabled}
                aria-label={option}
                className="mt-0.5"
                onCheckedChange={(checked) =>
                  onChange(checked ? [...selected, option] : selected.filter((item) => item !== option))
                }
              />
              <span className="text-ui-sm">{option}</span>
            </Label>
          );
        })}
      </div>
    );
  }

  if (field.kind === 'number') {
    return (
      <Input
        type="number"
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        aria-label={field.label}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  return (
    <Textarea
      value={typeof value === 'string' ? value : ''}
      disabled={disabled}
      aria-label={field.label}
      placeholder={field.kind === 'array' ? 'One item per line' : ''}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function FormCard({ request, gates, answer, busy }: KindCardProps) {
  const parsed = parseForm(request.schema);
  const canSubmit = canOffer(gates, 'submitted');

  const [values, setValues] = useState<Record<string, FieldValue>>(() => {
    const initial: Record<string, FieldValue> = {};
    for (const field of parsed?.fields ?? []) initial[field.key] = initialValue(field);
    return initial;
  });
  const [raw, setRaw] = useState('');
  const [rawError, setRawError] = useState<string | null>(null);

  const missing = parsed?.fields.filter((field) => field.required && isEmpty(field, values[field.key])) ?? [];

  const submitForm = (): void => {
    if (parsed === null || !canSubmit || missing.length > 0) return;
    answer({ kind: 'submitted', values: toSubmitted(parsed.fields, values) });
  };

  const submitJson = (): void => {
    if (!canSubmit) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      setRawError('That is not valid JSON.');
      return;
    }
    if (!isRecord(parsedJson)) {
      setRawError('The values must be a JSON object.');
      return;
    }
    setRawError(null);
    answer({ kind: 'submitted', values: parsedJson });
  };

  return (
    <AttentionFrame request={request}>
      {parsed === null ? (
        <div className="space-y-1.5">
          <p className="text-ui-2xs text-muted-foreground">
            This form's schema is not one this build can draw. Enter the values as a JSON object.
          </p>
          <Textarea
            variant="mono"
            value={raw}
            onChange={(event) => {
              setRaw(event.target.value);
              setRawError(null);
            }}
            placeholder='{ "field": "value" }'
            aria-label="Form values as JSON"
            disabled={busy || !canSubmit}
          />
          {rawError === null ? null : <p className="text-ui-2xs text-destructive">{rawError}</p>}
        </div>
      ) : (
        <div className="space-y-3">
          {parsed.fields.map((field) => {
            const control = (
              <FieldControl
                field={field}
                value={values[field.key]}
                disabled={busy || !canSubmit}
                onChange={(next) => setValues((previous) => ({ ...previous, [field.key]: next }))}
              />
            );
            const isMissing = missing.includes(field);
            return (
              <div key={field.key} className="space-y-1">
                {field.kind === 'boolean' ? (
                  control
                ) : (
                  <Label className="block space-y-1 font-normal">
                    <span className="flex items-center gap-1 text-ui-sm font-medium">
                      {field.label}
                      {field.required ? <span className="text-destructive">*</span> : null}
                    </span>
                    {field.description === undefined ? null : <SafeText>{field.description}</SafeText>}
                    {control}
                  </Label>
                )}
                {isMissing ? <p className="text-ui-2xs text-destructive">This field is required.</p> : null}
              </div>
            );
          })}
        </div>
      )}

      {canSubmit ? (
        <Button
          type="button"
          size="sm"
          disabled={busy || (parsed !== null && missing.length > 0)}
          onClick={parsed === null ? submitJson : submitForm}
        >
          Submit form
        </Button>
      ) : (
        <p className="text-ui-2xs text-muted-foreground">
          This harness does not accept form submissions, so they are not offered.
        </p>
      )}

      <DecisionControls
        request={request}
        gates={gates}
        answer={answer}
        busy={busy}
        specs={standardDecisions(request)}
      />
      <CardLifecycleFooter request={request} now={Date.now()} />
    </AttentionFrame>
  );
}

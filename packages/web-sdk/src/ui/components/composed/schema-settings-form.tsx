/**
 * `<SchemaSettingsForm />` — one reusable JSON-schema settings form.
 *
 * Plugin settings, harness settings, and anything else declared with a
 * `PluginSettingsSchema` render through this single component: one field layout,
 * one validation pass, one save affordance. Splitting it per feature is how the
 * two copies drifted apart last time.
 *
 * Supported property types: `string`, `number`, `integer`, `boolean`, `enum`,
 * and `array` of strings. Anything richer belongs inside the owner's own
 * `onSettingsChange`, not in a generic form.
 */
import { type ComponentProps, type FormEvent, type RefObject, useCallback, useRef, useState } from 'react';
import type { PluginSettingProperty } from '../../../plugins/manifest.ts';
import { schemaConstraintsForProperty } from '../../../shared/plugin-settings.ts';
import {
  type SchemaFieldConstraints,
  shouldShowFieldError,
  validateSchemaValue,
} from '../../lib/schema-validation.ts';
import { cn } from '../../lib/utils.ts';
import { Field } from '../field.tsx';
import { ListFrame } from '../list-frame.tsx';
import { Alert, AlertDescription } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { Input } from '../ui/input.tsx';
import { Label } from '../ui/label.tsx';
import { Select, SelectItem } from '../ui/select.tsx';
import { Switch } from '../ui/switch.tsx';
import { Textarea } from '../ui/textarea.tsx';

/** A schema property plus the optional constraints a host may add to it. */
export type SchemaSettingProperty = PluginSettingProperty;

export type SchemaSettingEntry = readonly [string, SchemaSettingProperty];

/** Focus a field inside a scoped container instead of a global `getElementById`. */
export function useFieldFocus(containerRef: RefObject<HTMLElement | null>) {
  return useCallback(
    (fieldId: string): void => {
      const root = containerRef.current;
      if (root === null) return;
      const escaped =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(fieldId) : fieldId;
      root.querySelector<HTMLElement>(`#${escaped}`)?.focus();
    },
    [containerRef],
  );
}

/** The validator kind a schema property maps onto. */
export function schemaConstraintsFor(prop: SchemaSettingProperty, required: boolean): SchemaFieldConstraints {
  return schemaConstraintsForProperty(prop, required);
}

function parseArrayLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

type ArrayLinesInputProps = Omit<
  ComponentProps<typeof Textarea>,
  'id' | 'required' | 'value' | 'onChange' | 'onBlur'
> & {
  readonly id: string;
  readonly required: boolean;
  readonly value: unknown;
  readonly onChange: (next: string[]) => void;
  readonly onBlur: () => void;
};

function ArrayLinesInput({ id, required, value, onChange, onBlur, ...props }: ArrayLinesInputProps) {
  const [focusedText, setFocusedText] = useState<string | null>(null);
  const committedText = Array.isArray(value) ? value.map(String).join('\n') : '';

  return (
    <Textarea
      {...props}
      id={id}
      variant="mono"
      rows={3}
      required={required}
      placeholder="One argument per line"
      value={focusedText ?? committedText}
      onFocus={() => setFocusedText(committedText)}
      onChange={(e) => {
        const nextText = e.target.value;
        setFocusedText(nextText);
        onChange(parseArrayLines(nextText));
      }}
      onBlur={() => {
        setFocusedText(null);
        onBlur();
      }}
      className="min-h-18 type-control-input-compact"
    />
  );
}

interface SchemaFieldRowProps {
  readonly entityId: string;
  readonly settingKey: string;
  readonly prop: SchemaSettingProperty;
  readonly rawValue: unknown;
  readonly required: boolean;
  readonly touched: boolean;
  readonly attempted: boolean;
  readonly onValueChange: (entityId: string, key: string, value: unknown) => void;
  readonly onBlurOrTouch: (entityId: string, key: string) => void;
}

function SchemaFieldRow({
  entityId,
  settingKey,
  prop,
  rawValue,
  required,
  touched,
  attempted,
  onValueChange,
  onBlurOrTouch,
}: SchemaFieldRowProps) {
  const fieldId = `${entityId}-setting-${settingKey}`;
  const descriptionId = prop.description ? `${fieldId}-description` : undefined;
  const labelText = prop.title ?? settingKey;
  const rawFieldErr = validateSchemaValue(schemaConstraintsFor(prop, required), rawValue);
  const fieldErr = shouldShowFieldError(touched, attempted, rawFieldErr);

  if (prop.type === 'boolean') {
    const errorId = fieldErr ? `${fieldId}-error` : undefined;
    const describedBy = [descriptionId, errorId].filter(Boolean).join(' ') || undefined;
    return (
      <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
        <div className="min-w-0 flex-1 space-y-0.5">
          <Label
            htmlFor={fieldId}
            className="cursor-pointer text-foreground touch-or-compact:text-ui-md type-label"
          >
            {labelText}
          </Label>
          {prop.description ? (
            <p id={descriptionId} className="text-muted-foreground type-caption">
              {prop.description}
            </p>
          ) : null}
          {fieldErr ? (
            <p id={errorId} className="text-destructive type-caption">
              {fieldErr}
            </p>
          ) : null}
        </div>
        <Switch
          id={fieldId}
          aria-invalid={fieldErr ? true : undefined}
          aria-describedby={describedBy}
          checked={Boolean(rawValue)}
          className="mt-0.5 shrink-0"
          onCheckedChange={(checked) => {
            onValueChange(entityId, settingKey, checked);
            onBlurOrTouch(entityId, settingKey);
          }}
        />
      </div>
    );
  }

  const isEnum = Array.isArray(prop.enum) && prop.enum.length > 0;
  const isNumeric = prop.type === 'number' || prop.type === 'integer';
  const inputType = isNumeric
    ? 'number'
    : prop.format === 'email'
      ? 'email'
      : prop.format === 'uri' || prop.format === 'url'
        ? 'url'
        : prop.format === 'password'
          ? 'password'
          : 'text';

  return (
    <div className="flex flex-col justify-between gap-2 py-2.5 first:pt-0 last:pb-0 compact:flex-row compact:items-start compact:gap-4">
      <div className="min-w-0 flex-1 space-y-0.5">
        <Label htmlFor={fieldId} className="text-foreground touch-or-compact:text-ui-md type-label">
          {labelText}
          {required ? (
            <>
              <span aria-hidden="true" className="ml-0.5 text-destructive">
                *
              </span>
              <span className="sr-only"> (required)</span>
            </>
          ) : null}
        </Label>
        {prop.description ? (
          <p id={descriptionId} className="text-muted-foreground type-caption">
            {prop.description}
          </p>
        ) : null}
      </div>
      <div className="w-full min-w-0 shrink-0 compact:w-56">
        <Field
          label={labelText}
          hideLabel
          htmlFor={fieldId}
          required={required}
          error={fieldErr}
          className="min-w-0"
        >
          {isEnum && prop.enum !== undefined ? (
            <Select
              id={fieldId}
              aria-describedby={descriptionId}
              required={required}
              value={rawValue !== undefined ? String(rawValue) : String(prop.enum[0])}
              onValueChange={(next) => {
                onValueChange(entityId, settingKey, next);
                onBlurOrTouch(entityId, settingKey);
              }}
            >
              {prop.enum.map((choice) => (
                <SelectItem key={String(choice)} value={String(choice)}>
                  {String(choice)}
                </SelectItem>
              ))}
            </Select>
          ) : prop.type === 'array' ? (
            <ArrayLinesInput
              id={fieldId}
              aria-describedby={descriptionId}
              required={required}
              value={rawValue}
              onChange={(next) => onValueChange(entityId, settingKey, next)}
              onBlur={() => onBlurOrTouch(entityId, settingKey)}
            />
          ) : (
            <Input
              id={fieldId}
              aria-describedby={descriptionId}
              type={inputType}
              inputMode={prop.type === 'integer' ? 'numeric' : isNumeric ? 'decimal' : undefined}
              step={prop.type === 'integer' ? 1 : undefined}
              min={prop.minimum}
              max={prop.maximum}
              required={required}
              value={rawValue === undefined ? '' : String(rawValue)}
              onChange={(e) => {
                if (!isNumeric) {
                  onValueChange(entityId, settingKey, e.target.value);
                  return;
                }
                if (e.target.value === '') {
                  onValueChange(entityId, settingKey, undefined);
                  return;
                }
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) onValueChange(entityId, settingKey, parsed);
              }}
              onBlur={() => onBlurOrTouch(entityId, settingKey)}
            />
          )}
        </Field>
      </div>
    </div>
  );
}

export interface SchemaSettingsFormProps {
  readonly entityId: string;
  readonly entries: readonly SchemaSettingEntry[];
  readonly requiredKeys: readonly string[];
  readonly currentSettings: Record<string, unknown>;
  readonly touchedSettings: Record<string, boolean>;
  readonly attempted: boolean;
  readonly saving: boolean;
  readonly saved: boolean;
  readonly onSave: (focusField: (fieldId: string) => void) => Promise<void>;
  readonly onSettingChange: (entityId: string, key: string, value: unknown) => void;
  readonly onSettingTouch: (entityId: string, key: string) => void;
  readonly className?: string | undefined;
}

/**
 * Reusable single-column JSON-schema settings form shared across plugin and harness rows.
 */
export function SchemaSettingsForm({
  entityId,
  entries,
  requiredKeys,
  currentSettings,
  touchedSettings,
  attempted,
  saving,
  saved,
  onSave,
  onSettingChange,
  onSettingTouch,
  className,
}: SchemaSettingsFormProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const focusField = useFieldFocus(formRef);

  if (entries.length === 0) return null;

  const invalidEntries = attempted
    ? entries
        .map(([key, prop]) => {
          const rawValue = Object.hasOwn(currentSettings, key) ? currentSettings[key] : prop.default;
          const err = validateSchemaValue(schemaConstraintsFor(prop, requiredKeys.includes(key)), rawValue);
          return err ? { key, label: prop.title ?? key, err } : null;
        })
        .filter((item): item is { key: string; label: string; err: string } => item !== null)
    : [];

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        void onSave(focusField);
      }}
      className={cn('space-y-3', className)}
    >
      {invalidEntries.length > 0 ? (
        <Alert variant="destructive" className="px-3 py-2">
          <AlertDescription className="space-y-1">
            <p className="font-medium">Fix {invalidEntries.length} setting(s) before saving:</p>
            <ul className="flex flex-wrap gap-x-3 gap-y-1">
              {invalidEntries.map((item) => (
                <li key={item.key}>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    onClick={() => focusField(`${entityId}-setting-${item.key}`)}
                    className="h-auto p-0 text-inherit underline underline-offset-2"
                  >
                    {item.label}
                  </Button>
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <ListFrame variant="bare">
        {entries.map(([key, prop]) => (
          <SchemaFieldRow
            key={key}
            entityId={entityId}
            settingKey={key}
            prop={prop}
            rawValue={Object.hasOwn(currentSettings, key) ? currentSettings[key] : prop.default}
            required={requiredKeys.includes(key)}
            touched={touchedSettings[key] === true}
            attempted={attempted}
            onValueChange={onSettingChange}
            onBlurOrTouch={onSettingTouch}
          />
        ))}
      </ListFrame>
      <div className="flex items-center gap-2 border-t border-border pt-2.5">
        <Button type="submit" size="xs" variant="secondary" loading={saving} disabled={saving}>
          {saving ? 'Saving…' : 'Save settings'}
        </Button>
        {saved ? (
          <span role="status" aria-live="polite" className="text-positive type-caption">
            Saved
          </span>
        ) : null}
      </div>
    </form>
  );
}

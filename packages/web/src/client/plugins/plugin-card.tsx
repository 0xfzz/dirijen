import type { PluginSnapshot } from '@dirijen/web-sdk/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  IconButton,
  Input,
  Label,
  Select,
  SelectItem,
  StatusBadge,
  Switch,
} from '@dirijen/web-sdk/ui';
import { ArrowDown, ArrowUp, Check, Trash, WarningCircle } from '@phosphor-icons/react';
import { type FormEvent, useRef } from 'react';
import { shouldShowFieldError, validateSchemaValue } from '../lib/form-validation.ts';
import { useFieldFocus } from '../lib/use-field-focus.ts';
import {
  type PluginSettingPropertyView,
  schemaConstraintsFor,
  schemaEntriesOf,
} from './plugin-settings-schema.ts';

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'active') return 'success';
  if (status === 'error') return 'danger';
  if (status === 'degraded') return 'warning';
  return 'neutral';
}

interface SettingFieldControlProps {
  readonly pluginId: string;
  readonly settingKey: string;
  readonly prop: PluginSettingPropertyView;
  readonly rawValue: unknown;
  readonly required: boolean;
  readonly touched: boolean;
  readonly attempted: boolean;
  readonly onValueChange: (pluginId: string, key: string, value: unknown) => void;
  readonly onBlurOrTouch: (pluginId: string, key: string) => void;
}

function SettingFieldControl({
  pluginId,
  settingKey,
  prop,
  rawValue,
  required,
  touched,
  attempted,
  onValueChange,
  onBlurOrTouch,
}: SettingFieldControlProps) {
  const fieldId = `${pluginId}-setting-${settingKey}`;
  const labelText = prop.title ?? settingKey;
  const rawFieldErr = validateSchemaValue(schemaConstraintsFor(prop, required), rawValue);
  const fieldErr = shouldShowFieldError(touched, attempted, rawFieldErr);

  if (prop.type === 'boolean') {
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={fieldId} className="text-ui-xs">
            {labelText}
          </Label>
          <Switch
            id={fieldId}
            checked={Boolean(rawValue)}
            onCheckedChange={(checked) => {
              onValueChange(pluginId, settingKey, checked);
              onBlurOrTouch(pluginId, settingKey);
            }}
          />
        </div>
        {prop.description ? <p className="text-ui-2xs text-muted-foreground">{prop.description}</p> : null}
      </div>
    );
  }

  const isEnum = Array.isArray(prop.enum) && prop.enum.length > 0;
  if (isEnum && prop.enum !== undefined) {
    return (
      <Field label={labelText} htmlFor={fieldId} required={required} hint={prop.description} error={fieldErr}>
        <Select
          id={fieldId}
          required={required}
          value={rawValue !== undefined ? String(rawValue) : String(prop.enum[0])}
          onValueChange={(next) => {
            onValueChange(pluginId, settingKey, next);
            onBlurOrTouch(pluginId, settingKey);
          }}
        >
          {prop.enum.map((choice) => (
            <SelectItem key={String(choice)} value={String(choice)}>
              {String(choice)}
            </SelectItem>
          ))}
        </Select>
      </Field>
    );
  }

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
    <Field label={labelText} htmlFor={fieldId} required={required} hint={prop.description} error={fieldErr}>
      <Input
        id={fieldId}
        type={inputType}
        inputMode={prop.type === 'integer' ? 'numeric' : isNumeric ? 'decimal' : undefined}
        step={prop.type === 'integer' ? 1 : undefined}
        min={prop.minimum}
        max={prop.maximum}
        required={required}
        value={rawValue === undefined ? '' : String(rawValue)}
        onChange={(e) => {
          const val = isNumeric
            ? e.target.value === ''
              ? undefined
              : Number(e.target.value)
            : e.target.value;
          onValueChange(pluginId, settingKey, val);
        }}
        onBlur={() => onBlurOrTouch(pluginId, settingKey)}
      />
    </Field>
  );
}

export interface PluginCardProps {
  readonly plugin: PluginSnapshot;
  readonly index: number;
  readonly totalCount: number;
  readonly currentSettings: Record<string, unknown>;
  readonly touchedSettings: Record<string, boolean>;
  readonly attempted: boolean;
  readonly saving: boolean;
  readonly saved: boolean;
  readonly onMove: (index: number, delta: -1 | 1) => Promise<void>;
  readonly onUninstall: (plugin: PluginSnapshot) => Promise<void>;
  readonly onToggle: (plugin: PluginSnapshot, enabled: boolean) => Promise<void>;
  readonly onSaveSettings: (plugin: PluginSnapshot, focusField: (fieldId: string) => void) => Promise<void>;
  readonly onSettingChange: (pluginId: string, key: string, value: unknown) => void;
  readonly onSettingTouch: (pluginId: string, key: string) => void;
}

export function PluginCard({
  plugin,
  index,
  totalCount,
  currentSettings,
  touchedSettings,
  attempted,
  saving,
  saved,
  onMove,
  onUninstall,
  onToggle,
  onSaveSettings,
  onSettingChange,
  onSettingTouch,
}: PluginCardProps) {
  const settingsFormRef = useRef<HTMLFormElement>(null);
  const focusSettingField = useFieldFocus(settingsFormRef);
  const schemaProps = schemaEntriesOf(plugin);
  const requiredKeys = plugin.settingsSchema?.required ?? [];

  return (
    <Card data-plugin-id={plugin.id}>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-ui-md">{plugin.displayName}</CardTitle>
            <StatusBadge tone={statusTone(plugin.status)}>{plugin.status}</StatusBadge>
            <Badge variant="outline">{plugin.layer}</Badge>
            <Badge variant="outline">{`priority ${plugin.priority}`}</Badge>
          </div>
          <CardDescription>
            {plugin.id} · v{plugin.version}
          </CardDescription>
        </div>
        <div className="flex items-center gap-1.5">
          <IconButton
            label="Move priority up"
            size="icon-sm"
            disabled={index === 0}
            onClick={() => void onMove(index, -1)}
          >
            <ArrowUp size={14} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Move priority down"
            size="icon-sm"
            disabled={index === totalCount - 1}
            onClick={() => void onMove(index, 1)}
          >
            <ArrowDown size={14} aria-hidden="true" />
          </IconButton>
          {plugin.layer !== 'builtin' ? (
            <IconButton
              label={`Uninstall ${plugin.displayName}`}
              size="icon-sm"
              onClick={() => void onUninstall(plugin)}
            >
              <Trash size={14} aria-hidden="true" />
            </IconButton>
          ) : null}
          <Switch
            checked={plugin.enabled}
            aria-label={`Toggle ${plugin.displayName}`}
            onCheckedChange={(value) => void onToggle(plugin, value)}
          />
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {plugin.capabilities.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1">
            {plugin.capabilities.map((cap) => (
              <Badge key={cap} variant="secondary">
                {cap}
              </Badge>
            ))}
          </div>
        ) : null}

        {plugin.lastError !== null ? (
          <Alert variant="destructive">
            <WarningCircle size={14} className="text-destructive" aria-hidden="true" />
            <AlertDescription>{plugin.lastError}</AlertDescription>
          </Alert>
        ) : null}

        {schemaProps.length > 0 ? (
          <form
            ref={settingsFormRef}
            noValidate
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              void onSaveSettings(plugin, focusSettingField);
            }}
            className="space-y-2.5 rounded-md border border-border/70 bg-muted/20 p-3"
          >
            <div className="text-ui-xs font-medium text-foreground">Settings</div>
            <div className="grid gap-3 sm:grid-cols-2">
              {schemaProps.map(([key, prop]) => (
                <SettingFieldControl
                  key={key}
                  pluginId={plugin.id}
                  settingKey={key}
                  prop={prop}
                  rawValue={currentSettings[key] ?? prop.default}
                  required={requiredKeys.includes(key)}
                  touched={touchedSettings[key] === true}
                  attempted={attempted}
                  onValueChange={onSettingChange}
                  onBlurOrTouch={onSettingTouch}
                />
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Button type="submit" size="xs" variant="secondary" disabled={saving}>
                {saving ? 'Saving…' : 'Save settings'}
              </Button>
              {saved ? (
                <span className="inline-flex items-center gap-1 text-ui-2xs text-positive">
                  <Check size={12} aria-hidden="true" />
                  <span>Saved</span>
                </span>
              ) : null}
            </div>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

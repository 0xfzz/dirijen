import type { PluginCapability } from '@dirijen/web-sdk';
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
  Checkbox,
  Field,
  IconButton,
  Input,
  Label,
  Select,
  SelectItem,
  StatusBadge,
  Switch,
  useToast,
} from '@dirijen/web-sdk/ui';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Plus,
  PuzzlePiece,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { shouldShowFieldError, validateRequiredText, validateSchemaValue } from '../lib/form-validation.ts';
import { disposePluginClient, isBrowserSafeMode } from './bootstrap.ts';

interface SchemaProperty {
  readonly type?: string;
  readonly title?: string;
  readonly description?: string;
  readonly default?: unknown;
  readonly enum?: readonly (string | number)[];
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly pattern?: string;
  readonly format?: string;
}

interface PluginRow {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly layer: string;
  readonly priority: number;
  readonly loadOrder: number;
  readonly status: string;
  readonly enabled: boolean;
  readonly lastError: string | null;
  readonly capabilities: readonly PluginCapability[];
  readonly requires: readonly string[];
  readonly clientUrl?: string;
  readonly stylesUrl?: string;
  readonly settings?: Record<string, unknown>;
  readonly settingsSchema?: {
    properties?: Record<string, SchemaProperty>;
    required?: readonly string[];
  } | null;
}

interface InstallPreview {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly capabilities: readonly PluginCapability[];
  readonly requires: readonly string[];
  readonly sourcePath: string;
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    return body.error?.message ?? `Request failed (${response.status})`;
  } catch {
    return `Request failed (${response.status})`;
  }
}

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'active') return 'success';
  if (status === 'error') return 'danger';
  if (status === 'degraded') return 'warning';
  return 'neutral';
}

export function PluginsManagerPage({ onBack }: { onBack?: () => void }) {
  const toast = useToast();
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [serverSafeMode, setServerSafeMode] = useState(false);
  const [restartRequired, setRestartRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftSettings, setDraftSettings] = useState<Record<string, Record<string, unknown>>>({});
  const [touchedSettings, setTouchedSettings] = useState<Record<string, Record<string, boolean>>>({});
  const [attemptedSettings, setAttemptedSettings] = useState<Record<string, boolean>>({});
  const [savingSettingsId, setSavingSettingsId] = useState<string | null>(null);
  const [savedSettingsId, setSavedSettingsId] = useState<string | null>(null);

  const [installPath, setInstallPath] = useState('');
  const [installTouched, setInstallTouched] = useState(false);
  const [installAttempted, setInstallAttempted] = useState(false);
  const [overwriteInstall, setOverwriteInstall] = useState(false);
  const [preview, setPreview] = useState<InstallPreview | null>(null);
  const [installing, setInstalling] = useState(false);

  const browserSafeMode = isBrowserSafeMode();

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/plugins', { credentials: 'same-origin' });
      if (!response.ok) throw new Error(await readErrorMessage(response));
      const body = (await response.json()) as { plugins: PluginRow[]; safeMode?: boolean };
      const rows = body.plugins ?? [];
      setPlugins(rows);
      setServerSafeMode(body.safeMode === true);
      setDraftSettings(Object.fromEntries(rows.map((row) => [row.id, { ...(row.settings ?? {}) }])));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const toggle = async (plugin: PluginRow, enabled: boolean): Promise<void> => {
    setError(null);
    try {
      if (!enabled) disposePluginClient(plugin.id);
      const response = await fetch(
        `/api/plugins/${encodeURIComponent(plugin.id)}/${enabled ? 'enable' : 'disable'}`,
        {
          method: 'POST',
          credentials: 'same-origin',
        },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response));
      const body = (await response.json()) as { restartRequired?: boolean };
      if (body.restartRequired === true) setRestartRequired(true);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const movePlugin = async (index: number, delta: -1 | 1): Promise<void> => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= plugins.length) return;
    const ordered = [...plugins];
    const [moved] = ordered.splice(index, 1);
    if (moved === undefined) return;
    ordered.splice(nextIndex, 0, moved);
    setError(null);
    try {
      const response = await fetch('/api/plugins/reorder', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ order: ordered.map((p) => p.id) }),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const uninstall = async (plugin: PluginRow): Promise<void> => {
    setError(null);
    try {
      disposePluginClient(plugin.id);
      const response = await fetch(`/api/plugins/${encodeURIComponent(plugin.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error(await readErrorMessage(response));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const saveSettings = async (plugin: PluginRow): Promise<void> => {
    setAttemptedSettings((prev) => ({ ...prev, [plugin.id]: true }));
    const requiredKeys = new Set(plugin.settingsSchema?.required ?? []);
    const current = draftSettings[plugin.id] ?? {};
    const schemaProps = Object.entries(plugin.settingsSchema?.properties ?? {});

    for (const [key, prop] of schemaProps) {
      const value = current[key] ?? prop.default;
      const err = validateSchemaValue(
        {
          kind:
            Array.isArray(prop.enum) && prop.enum.length > 0
              ? 'enum'
              : prop.type === 'boolean'
                ? 'boolean'
                : prop.type === 'integer'
                  ? 'integer'
                  : prop.type === 'number'
                    ? 'number'
                    : 'string',
          required: requiredKeys.has(key),
          minLength: prop.minLength,
          maxLength: prop.maxLength,
          minimum: prop.minimum,
          maximum: prop.maximum,
          pattern: prop.pattern,
          format: prop.format,
        },
        value,
      );
      if (err !== null) {
        document.getElementById(`${plugin.id}-setting-${key}`)?.focus();
        return;
      }
    }

    setSavingSettingsId(plugin.id);
    setSavedSettingsId(null);
    setError(null);
    try {
      const response = await fetch(`/api/plugins/${encodeURIComponent(plugin.id)}/settings`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ settings: current }),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response));
      await refresh();
      setSavedSettingsId(plugin.id);
      setAttemptedSettings((prev) => ({ ...prev, [plugin.id]: false }));
      toast.push(`Saved ${plugin.displayName} settings.`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettingsId(null);
    }
  };

  const rawInstallError = validateRequiredText(installPath, 'Plugin directory path');
  const installError = shouldShowFieldError(installTouched, installAttempted, rawInstallError);

  const runInstall = async (previewOnly: boolean): Promise<void> => {
    setInstallAttempted(true);
    const trimmed = installPath.trim();
    if (trimmed === '') {
      document.getElementById('plugin-install-path')?.focus();
      return;
    }
    setInstalling(true);
    setError(null);
    try {
      const response = await fetch('/api/plugins/install', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: trimmed, overwrite: overwriteInstall, preview: previewOnly }),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response));
      const body = (await response.json()) as { plugin?: InstallPreview; restartRequired?: boolean };
      if (previewOnly) {
        setPreview(body.plugin ?? null);
      } else {
        setPreview(null);
        setInstallPath('');
        setInstallTouched(false);
        setInstallAttempted(false);
        if (body.restartRequired === true) setRestartRequired(true);
        await refresh();
        toast.push(`Installed plugin from ${trimmed}.`, 'success');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  };

  const setSettingValue = (pluginId: string, key: string, value: unknown): void => {
    if (savedSettingsId === pluginId) setSavedSettingsId(null);
    setDraftSettings((prev) => ({
      ...prev,
      [pluginId]: { ...(prev[pluginId] ?? {}), [key]: value },
    }));
  };

  const markSettingTouched = (pluginId: string, key: string): void => {
    setTouchedSettings((prev) => ({
      ...prev,
      [pluginId]: { ...(prev[pluginId] ?? {}), [key]: true },
    }));
  };

  const toggleBrowserSafeMode = (): void => {
    const url = new URL(window.location.href);
    if (browserSafeMode) url.searchParams.delete('safeMode');
    else url.searchParams.set('safeMode', '1');
    window.location.assign(url.toString());
  };

  return (
    <div
      data-slot="plugins-manager"
      className="min-h-dvh bg-background pt-[env(safe-area-inset-top)] text-foreground"
    >
      <div className="mx-auto max-w-5xl space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <PuzzlePiece size={20} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <div>
              <h1 className="text-ui-lg font-semibold">Plugins</h1>
              <p className="text-ui-sm text-muted-foreground">
                Install, order, configure, and isolate Dirijen extensions.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={toggleBrowserSafeMode}>
              {browserSafeMode ? 'Exit browser safe mode' : 'Browser safe mode'}
            </Button>
            {onBack ? (
              <Button type="button" variant="secondary" size="sm" onClick={onBack} className="gap-1.5">
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Back</span>
              </Button>
            ) : null}
          </div>
        </div>

        {serverSafeMode || browserSafeMode ? (
          <Alert variant="warning">
            <WarningCircle size={15} className="text-warning" aria-hidden="true" />
            <AlertDescription>
              Safe mode is active — non-builtin plugins are bypassed for this session.
            </AlertDescription>
          </Alert>
        ) : null}

        {restartRequired ? (
          <Alert variant="warning" data-testid="plugins-restart-banner">
            <WarningCircle size={15} className="text-warning" aria-hidden="true" />
            <AlertDescription>
              A plugin contributing harness providers changed. Restart the Dirijen server to apply adapter
              changes.
            </AlertDescription>
          </Alert>
        ) : null}

        {error ? (
          <Alert variant="destructive">
            <WarningCircle size={15} className="text-destructive" aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle className="text-ui-md">Install local plugin</CardTitle>
            <CardDescription>
              Inspect requested capabilities before installing a plugin directory.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              noValidate
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                void runInstall(false);
              }}
              className="space-y-3"
            >
              <Field
                label="Plugin directory path"
                htmlFor="plugin-install-path"
                required
                error={installError}
              >
                <Input
                  id="plugin-install-path"
                  value={installPath}
                  required
                  disabled={installing}
                  onChange={(e) => {
                    setInstallPath(e.target.value);
                    setPreview(null);
                  }}
                  onBlur={() => setInstallTouched(true)}
                  placeholder="e.g. /opt/dirijen-plugins/my-plugin"
                  enterKeyHint="go"
                  spellCheck={false}
                  autoComplete="off"
                />
              </Field>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="plugin-install-overwrite"
                    checked={overwriteInstall}
                    disabled={installing}
                    onCheckedChange={(checked) => setOverwriteInstall(checked === true)}
                  />
                  <Label
                    htmlFor="plugin-install-overwrite"
                    className="cursor-pointer text-ui-xs text-muted-foreground"
                  >
                    Overwrite existing installation
                  </Label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={installing}
                    onClick={() => void runInstall(true)}
                  >
                    Preview
                  </Button>
                  <Button type="submit" size="sm" disabled={installing} className="gap-1.5">
                    <Plus size={14} aria-hidden="true" />
                    <span>{installing ? 'Installing…' : 'Install'}</span>
                  </Button>
                </div>
              </div>
              {preview !== null ? (
                <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-ui-xs">
                  <div className="font-medium text-foreground">
                    {preview.displayName} ({preview.id} v{preview.version})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {preview.capabilities.length === 0 ? (
                      <Badge variant="outline">No elevated capabilities</Badge>
                    ) : (
                      preview.capabilities.map((cap) => (
                        <Badge key={cap} variant="secondary">
                          {cap}
                        </Badge>
                      ))
                    )}
                  </div>
                </div>
              ) : null}
            </form>
          </CardContent>
        </Card>

        {loading ? <p className="text-ui-sm text-muted-foreground">Loading…</p> : null}

        <div className="grid gap-3">
          {plugins.map((plugin, index) => {
            const schemaProps = Object.entries(plugin.settingsSchema?.properties ?? {});
            const currentSettings = draftSettings[plugin.id] ?? {};
            return (
              <Card key={plugin.id} data-plugin-id={plugin.id}>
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
                      onClick={() => void movePlugin(index, -1)}
                    >
                      <ArrowUp size={14} aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label="Move priority down"
                      size="icon-sm"
                      disabled={index === plugins.length - 1}
                      onClick={() => void movePlugin(index, 1)}
                    >
                      <ArrowDown size={14} aria-hidden="true" />
                    </IconButton>
                    {plugin.layer !== 'builtin' ? (
                      <IconButton
                        label={`Uninstall ${plugin.displayName}`}
                        size="icon-sm"
                        onClick={() => void uninstall(plugin)}
                      >
                        <Trash size={14} aria-hidden="true" />
                      </IconButton>
                    ) : null}
                    <Switch
                      checked={plugin.enabled}
                      aria-label={`Toggle ${plugin.displayName}`}
                      onCheckedChange={(value) => void toggle(plugin, value)}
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
                      noValidate
                      onSubmit={(event: FormEvent<HTMLFormElement>) => {
                        event.preventDefault();
                        void saveSettings(plugin);
                      }}
                      className="space-y-2.5 rounded-md border border-border/70 bg-muted/20 p-3"
                    >
                      <div className="text-ui-xs font-medium text-foreground">Settings</div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {schemaProps.map(([key, prop]) => {
                          const fieldId = `${plugin.id}-setting-${key}`;
                          const rawValue = currentSettings[key] ?? prop.default;
                          const labelText = prop.title ?? key;
                          const required = (plugin.settingsSchema?.required ?? []).includes(key);
                          const isEnum = Array.isArray(prop.enum) && prop.enum.length > 0;
                          const kind = isEnum
                            ? 'enum'
                            : prop.type === 'boolean'
                              ? 'boolean'
                              : prop.type === 'integer'
                                ? 'integer'
                                : prop.type === 'number'
                                  ? 'number'
                                  : 'string';
                          const rawFieldErr = validateSchemaValue(
                            {
                              kind,
                              required,
                              minLength: prop.minLength,
                              maxLength: prop.maxLength,
                              minimum: prop.minimum,
                              maximum: prop.maximum,
                              pattern: prop.pattern,
                              format: prop.format,
                            },
                            rawValue,
                          );
                          const fieldErr = shouldShowFieldError(
                            touchedSettings[plugin.id]?.[key] === true,
                            attemptedSettings[plugin.id] === true,
                            rawFieldErr,
                          );

                          if (prop.type === 'boolean') {
                            return (
                              <div key={key} className="space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                  <Label htmlFor={fieldId} className="text-ui-xs">
                                    {labelText}
                                  </Label>
                                  <Switch
                                    id={fieldId}
                                    checked={Boolean(rawValue)}
                                    onCheckedChange={(checked) => {
                                      setSettingValue(plugin.id, key, checked);
                                      markSettingTouched(plugin.id, key);
                                    }}
                                  />
                                </div>
                                {prop.description ? (
                                  <p className="text-ui-2xs text-muted-foreground">{prop.description}</p>
                                ) : null}
                              </div>
                            );
                          }
                          if (isEnum && prop.enum !== undefined) {
                            return (
                              <Field
                                key={key}
                                label={labelText}
                                htmlFor={fieldId}
                                required={required}
                                hint={prop.description}
                                error={fieldErr}
                              >
                                <Select
                                  id={fieldId}
                                  required={required}
                                  value={rawValue !== undefined ? String(rawValue) : String(prop.enum[0])}
                                  onValueChange={(next) => {
                                    setSettingValue(plugin.id, key, next);
                                    markSettingTouched(plugin.id, key);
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
                          return (
                            <Field
                              key={key}
                              label={labelText}
                              htmlFor={fieldId}
                              required={required}
                              hint={prop.description}
                              error={fieldErr}
                            >
                              <Input
                                id={fieldId}
                                type={
                                  isNumeric
                                    ? 'number'
                                    : prop.format === 'email'
                                      ? 'email'
                                      : prop.format === 'uri' || prop.format === 'url'
                                        ? 'url'
                                        : prop.format === 'password'
                                          ? 'password'
                                          : 'text'
                                }
                                inputMode={
                                  prop.type === 'integer' ? 'numeric' : isNumeric ? 'decimal' : undefined
                                }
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
                                  setSettingValue(plugin.id, key, val);
                                }}
                                onBlur={() => markSettingTouched(plugin.id, key)}
                              />
                            </Field>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="submit"
                          size="xs"
                          variant="secondary"
                          disabled={savingSettingsId === plugin.id}
                        >
                          {savingSettingsId === plugin.id ? 'Saving…' : 'Save settings'}
                        </Button>
                        {savedSettingsId === plugin.id ? (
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
          })}
        </div>
      </div>
    </div>
  );
}

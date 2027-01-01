import type { ManagedAdapterSnapshot } from '@dirijen/web-sdk/contracts';
import { Badge, Button, defineSurface, SchemaSettingsForm, Switch } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, Trash } from '@phosphor-icons/react';
import { useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import type { ExtensionStatusTone } from '../settings/extension-row.tsx';
import { schemaEntriesFrom } from '../settings/schema-settings.ts';
import { HarnessRow } from './harness-row.tsx';

function formatAuthSummary(
  auth: Extract<NonNullable<ManagedAdapterSnapshot['probe']>, { installed: true }>['auth'],
): {
  text: string;
  envOverride?: string;
} {
  if (auth.state === 'authenticated') {
    const parts = [auth.mode, auth.account, auth.provider].filter(
      (part): part is string => typeof part === 'string' && part !== '',
    );
    const envOverride = auth.provider?.startsWith('env:') ? auth.provider.slice(4) : undefined;
    return {
      text: `authenticated (${parts.join(' · ')})`,
      ...(envOverride ? { envOverride } : {}),
    };
  }
  if (auth.state === 'unauthenticated') {
    return { text: `unauthenticated (${auth.reason})` };
  }
  return { text: 'unknown' };
}
function statusTone(status: ManagedAdapterSnapshot['status']): ExtensionStatusTone {
  if (status === 'active') return 'success';
  if (status === 'error') return 'danger';
  return 'neutral';
}

export interface HarnessCardProps {
  readonly harness: ManagedAdapterSnapshot;
  readonly currentSettings: Record<string, unknown>;
  /** Which fields the user has already edited (so errors appear after a real edit). */
  readonly touchedSettings?: Record<string, boolean> | undefined;
  /** A save has been attempted, so every invalid field should surface. */
  readonly attempted?: boolean | undefined;
  readonly busy: boolean;
  readonly saving: boolean;
  readonly saved: boolean;
  readonly onToggle: (harness: ManagedAdapterSnapshot, enabled: boolean) => Promise<void>;
  readonly onReload: (harness: ManagedAdapterSnapshot) => Promise<void>;
  readonly onProbe: (harness: ManagedAdapterSnapshot) => Promise<void>;
  readonly onUninstall: (harness: ManagedAdapterSnapshot) => Promise<void>;
  readonly onSaveSettings: (
    harness: ManagedAdapterSnapshot,
    focusField: (fieldId: string) => void,
  ) => Promise<void>;
  readonly onSettingChange: (harnessId: string, key: string, value: unknown) => void;
  readonly onSettingTouch: (harnessId: string, key: string) => void;
}

export const HarnessCard = defineSurface('harnesses.card', HarnessCardView);

/**
 * One managed harness row: its own mark, a live status, the settings its manifest
 * declares, and the lifecycle actions (reload, probe, disable, uninstall).
 *
 * Nothing here is harness-specific — the schema drives the form and the icons come
 * from the harness itself, so a brand-new BYO harness renders identically.
 */
function HarnessCardView({
  harness,
  currentSettings,
  touchedSettings = {},
  attempted = false,
  busy,
  saving,
  saved,
  onToggle,
  onReload,
  onProbe,
  onUninstall,
  onSaveSettings,
  onSettingChange,
  onSettingTouch,
}: HarnessCardProps) {
  const schemaProps = schemaEntriesFrom(harness.settingsSchema);
  const requiredKeys = harness.settingsSchema?.required ?? [];
  const [confirmingUninstall, setConfirmingUninstall] = useState(false);
  const probe = harness.probe;

  return (
    <DisplayTarget
      input={{
        id: `settings.harness:${harness.id}`,
        domain: 'settings.harness',
        kind: harness.status,
        surface: 'modal',
        payload: harness,
        context: { compact: false },
      }}
      fallback={
        <HarnessRow
          harnessId={harness.id}
          icon={<HarnessGlyph adapterId={harness.id} size={16} />}
          title={harness.displayName}
          description={
            harness.status === 'error' && harness.error
              ? harness.error
              : (harness.description ?? `${harness.id} · v${harness.version}`)
          }
          statusLabel={harness.status}
          statusTone={statusTone(harness.status)}
          settingsLabel="Configure"
          primaryAction={
            harness.status === 'error' ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void onProbe(harness)}
                className="gap-1.5"
              >
                <ArrowsClockwise size={14} aria-hidden="true" />
                <span>Retry probe</span>
              </Button>
            ) : harness.enabled ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                title="Re-probe the binary and credentials"
                onClick={() => void onProbe(harness)}
              >
                Probe
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void onToggle(harness, true)}
              >
                Enable
              </Button>
            )
          }
          secondaryActions={
            harness.enabled ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                title="Re-load the harness from disk (no restart)"
                onClick={() => void onReload(harness)}
                className="gap-1.5"
              >
                <ArrowsClockwise size={14} aria-hidden="true" />
                <span>Reload</span>
              </Button>
            ) : null
          }
          toggle={
            <Switch
              checked={harness.enabled}
              aria-label={`Toggle ${harness.displayName}`}
              disabled={busy}
              onCheckedChange={(value) => void onToggle(harness, value)}
            />
          }
          settingsContent={
            schemaProps.length > 0 ? (
              <SchemaSettingsForm
                entityId={harness.id}
                entries={schemaProps}
                requiredKeys={requiredKeys}
                currentSettings={currentSettings}
                touchedSettings={touchedSettings}
                attempted={attempted}
                saving={saving}
                saved={saved}
                onSave={(focusField) => onSaveSettings(harness, focusField)}
                onSettingChange={onSettingChange}
                onSettingTouch={onSettingTouch}
              />
            ) : (
              <p className="type-caption text-muted-foreground">
                This harness declares no settings, so there is nothing to configure.
              </p>
            )
          }
          infoContent={
            <div className="space-y-2 text-ui-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>Source: {harness.source}</span>
                <span>Tier: {harness.adapterInfo?.tier ?? '—'}</span>
                {probe?.installed === true ? <span>Binary: {probe.binary}</span> : null}
                {probe?.installed === true ? <span>Detected: {probe.version}</span> : null}
                {probe?.installed === true
                  ? (() => {
                      const summary = formatAuthSummary(probe.auth);
                      return (
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <span>Auth: {summary.text}</span>
                          {summary.envOverride ? (
                            <Badge variant="outline" title="Overridden by environment variable">
                              env:{summary.envOverride}
                            </Badge>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            onClick={() => void onProbe(harness)}
                          >
                            Refresh Auth
                          </Button>
                        </span>
                      );
                    })()
                  : null}
                {probe?.installed === false ? <span>Not installed: {probe.reason}</span> : null}
              </div>
              <p className="break-all type-identifier">{harness.sourcePath}</p>
              {harness.adapterInfo ? (
                <div className="flex flex-wrap items-center gap-1">
                  {Object.entries(harness.adapterInfo.capabilities)
                    .filter(([, value]) => value === true)
                    .map(([name]) => (
                      <Badge key={name} variant="secondary">
                        {name}
                      </Badge>
                    ))}
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {confirmingUninstall ? (
                  <>
                    <Button
                      type="button"
                      variant="destructive"
                      size="xs"
                      disabled={busy}
                      onClick={() => {
                        setConfirmingUninstall(false);
                        void onUninstall(harness);
                      }}
                    >
                      Confirm uninstall
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={busy}
                      onClick={() => setConfirmingUninstall(false)}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    aria-label={`Uninstall ${harness.displayName}`}
                    title="Remove this harness from the host"
                    className="gap-1.5 text-muted-foreground hover:text-destructive"
                    onClick={() => setConfirmingUninstall(true)}
                  >
                    <Trash size={12} aria-hidden="true" />
                    <span>Uninstall</span>
                  </Button>
                )}
              </div>
            </div>
          }
        />
      }
    />
  );
}

import type { PluginSnapshot } from '@dirijen/web-sdk/contracts';
import { Badge, Button, IconButton, SchemaSettingsForm, Switch } from '@dirijen/web-sdk/ui';
import { ArrowDown, ArrowUp, Trash } from '@phosphor-icons/react';
import { useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { ExtensionRow, type ExtensionStatusTone } from '../settings/extension-row.tsx';
import { schemaEntriesOf } from '../settings/schema-settings.ts';

function statusTone(status: string): ExtensionStatusTone {
  if (status === 'active') return 'success';
  if (status === 'error') return 'danger';
  if (status === 'degraded') return 'warning';
  return 'neutral';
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
  readonly busy?: boolean | undefined;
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
  busy = false,
  onMove,
  onUninstall,
  onToggle,
  onSaveSettings,
  onSettingChange,
  onSettingTouch,
}: PluginCardProps) {
  const schemaProps = schemaEntriesOf(plugin);
  const requiredKeys = plugin.settingsSchema?.required ?? [];
  const [confirmingUninstall, setConfirmingUninstall] = useState(false);
  const capCount = plugin.capabilities.length;
  const infoLabel = capCount > 0 ? `${capCount} ${capCount === 1 ? 'capability' : 'capabilities'}` : 'Info';

  return (
    <DisplayTarget
      input={{
        id: `settings.plugin:${plugin.id}`,
        domain: 'settings.plugin',
        kind: plugin.status,
        surface: 'modal',
        payload: plugin,
        context: { compact: false },
      }}
      fallback={
        <ExtensionRow
          dataPluginId={plugin.id}
          title={plugin.displayName}
          subtitle={`${plugin.id} · v${plugin.version}`}
          statusLabel={plugin.status}
          statusTone={statusTone(plugin.status)}
          settingsLabel="Configure"
          infoLabel={infoLabel}
          error={plugin.lastError}
          actions={
            <>
              <IconButton
                label="Move priority up"
                size="icon-sm"
                variant="ghost"
                disabled={busy || index === 0}
                onClick={() => void onMove(index, -1)}
              >
                <ArrowUp size={14} aria-hidden="true" />
              </IconButton>
              <IconButton
                label="Move priority down"
                size="icon-sm"
                variant="ghost"
                disabled={busy || index === totalCount - 1}
                onClick={() => void onMove(index, 1)}
              >
                <ArrowDown size={14} aria-hidden="true" />
              </IconButton>
              {plugin.layer !== 'builtin' ? (
                confirmingUninstall ? (
                  <>
                    <Button
                      type="button"
                      variant="destructive"
                      size="xs"
                      disabled={busy}
                      onClick={() => {
                        setConfirmingUninstall(false);
                        void onUninstall(plugin);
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
                  <IconButton
                    label={`Uninstall ${plugin.displayName}`}
                    size="icon-sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-destructive"
                    disabled={busy}
                    onClick={() => setConfirmingUninstall(true)}
                  >
                    <Trash size={14} aria-hidden="true" />
                  </IconButton>
                )
              ) : null}
              <Switch
                checked={plugin.enabled}
                aria-label={`Toggle ${plugin.displayName}`}
                className="ml-1"
                disabled={busy}
                onCheckedChange={(value) => void onToggle(plugin, value)}
              />
            </>
          }
          settingsContent={
            schemaProps.length > 0 ? (
              <SchemaSettingsForm
                entityId={plugin.id}
                entries={schemaProps}
                requiredKeys={requiredKeys}
                currentSettings={currentSettings}
                touchedSettings={touchedSettings}
                attempted={attempted}
                saving={saving}
                saved={saved}
                onSave={(focusField) => onSaveSettings(plugin, focusField)}
                onSettingChange={onSettingChange}
                onSettingTouch={onSettingTouch}
              />
            ) : undefined
          }
          infoContent={
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-muted-foreground">
                <span>Layer: {plugin.layer}</span>
                <span>Priority: {plugin.priority}</span>
              </div>
              {capCount > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  {plugin.capabilities.map((cap) => (
                    <Badge key={cap} variant="secondary">
                      {cap}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </>
          }
        />
      }
    />
  );
}

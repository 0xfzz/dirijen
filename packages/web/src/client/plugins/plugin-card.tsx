import type { PluginSnapshot } from '@dirijen/web-sdk/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  IconButton,
  SchemaSettingsForm,
  StatusBadge,
  Switch,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowDown, ArrowUp, Trash, WarningCircle } from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';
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
  readonly layout?: 'row' | 'table' | undefined;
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

function UninstallControl({
  plugin,
  busy,
  confirming,
  tableLayout,
  onSetConfirming,
  onUninstall,
}: {
  readonly plugin: PluginSnapshot;
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly tableLayout: boolean;
  readonly onSetConfirming: (next: boolean) => void;
  readonly onUninstall: (plugin: PluginSnapshot) => Promise<void>;
}) {
  if (plugin.layer === 'builtin') return null;
  if (confirming) {
    return (
      <>
        <Button
          type="button"
          variant="destructive"
          size="xs"
          disabled={busy}
          onClick={() => {
            onSetConfirming(false);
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
          onClick={() => onSetConfirming(false)}
        >
          Cancel
        </Button>
      </>
    );
  }
  if (tableLayout) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        responsiveTouch
        disabled={busy}
        onClick={() => onSetConfirming(true)}
        className="text-destructive hover:text-destructive"
      >
        Remove
      </Button>
    );
  }
  return (
    <IconButton
      label={`Uninstall ${plugin.displayName}`}
      size="icon-sm"
      variant="ghost"
      className="text-muted-foreground hover:text-destructive"
      disabled={busy}
      onClick={() => onSetConfirming(true)}
    >
      <Trash size={14} aria-hidden="true" />
    </IconButton>
  );
}

function PluginTableRow({
  plugin,
  index,
  totalCount,
  infoLabel,
  hasSettings,
  confirmingUninstall,
  busy,
  onSetConfirming,
  onMove,
  onUninstall,
  onToggle,
  settingsContent,
  infoContent,
}: {
  readonly plugin: PluginSnapshot;
  readonly index: number;
  readonly totalCount: number;
  readonly infoLabel: string;
  readonly hasSettings: boolean;
  readonly confirmingUninstall: boolean;
  readonly busy: boolean;
  readonly onSetConfirming: (next: boolean) => void;
  readonly onMove: (index: number, delta: -1 | 1) => Promise<void>;
  readonly onUninstall: (plugin: PluginSnapshot) => Promise<void>;
  readonly onToggle: (plugin: PluginSnapshot, enabled: boolean) => Promise<void>;
  readonly settingsContent: ReactNode;
  readonly infoContent: ReactNode;
}) {
  const [openSection, setOpenSection] = useState<'settings' | 'info' | null>(null);
  const toggleSection = (section: 'settings' | 'info'): void => {
    setOpenSection((prev) => (prev === section ? null : section));
  };

  return (
    <div data-plugin-id={plugin.id} className="border-b border-border px-4 py-3 last:border-b-0">
      {/* Name, state and the switch; ordering and removal live in Details. */}
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              'truncate text-ui-sm font-medium',
              plugin.enabled ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {plugin.displayName}
          </div>
          <div className="truncate text-ui-xs text-muted-foreground">
            {`v${plugin.version} · ${plugin.id} · ${plugin.layer}`}
          </div>
        </div>
        <StatusBadge tone={statusTone(plugin.status)} size="sm" className="shrink-0">
          {plugin.status}
        </StatusBadge>
        <div className="flex min-h-11 w-11 shrink-0 items-center justify-end">
          <Switch
            checked={plugin.enabled}
            aria-label={`Toggle ${plugin.displayName}`}
            disabled={busy}
            onCheckedChange={(value) => void onToggle(plugin, value)}
          />
        </div>
      </div>

      <div className="-ml-2 flex flex-wrap items-center gap-1">
        {hasSettings ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-ui="extension-toggle-settings"
            aria-expanded={openSection === 'settings'}
            title="Configure plugin settings"
            onClick={() => toggleSection('settings')}
            className="coarse:h-11"
          >
            Configure
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="extension-toggle-info"
          aria-expanded={openSection === 'info'}
          onClick={() => toggleSection('info')}
          className="text-muted-foreground coarse:h-11 hover:text-foreground"
        >
          {infoLabel}
        </Button>
      </div>

      {plugin.lastError ? (
        <Alert variant="destructive" size="compact" className="mt-2.5">
          <WarningCircle size={14} className="text-destructive" aria-hidden="true" />
          <AlertDescription>{plugin.lastError}</AlertDescription>
        </Alert>
      ) : null}

      {openSection === 'settings' && hasSettings ? (
        <div className="mt-3 rounded-md border border-border bg-surface-panel px-3.5 py-3">
          {settingsContent}
        </div>
      ) : null}

      {openSection === 'info' ? (
        <div className="mt-3 space-y-2.5 rounded-md border border-border bg-surface-panel px-3.5 py-3">
          {infoContent}
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
            <span className="mr-auto text-ui-xs text-muted-foreground">Load order</span>
            <IconButton
              label="Move priority up"
              size="icon-sm"
              variant="outline"
              disabled={busy || index === 0}
              onClick={() => void onMove(index, -1)}
              className="coarse:size-11"
            >
              <ArrowUp size={14} aria-hidden="true" />
            </IconButton>
            <IconButton
              label="Move priority down"
              size="icon-sm"
              variant="outline"
              disabled={busy || index === totalCount - 1}
              onClick={() => void onMove(index, 1)}
              className="coarse:size-11"
            >
              <ArrowDown size={14} aria-hidden="true" />
            </IconButton>
            <UninstallControl
              plugin={plugin}
              busy={busy}
              confirming={confirmingUninstall}
              tableLayout
              onSetConfirming={onSetConfirming}
              onUninstall={onUninstall}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function PluginCard({
  plugin,
  index,
  totalCount,
  layout = 'row',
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
  const infoLabel =
    layout === 'table'
      ? 'Details'
      : capCount > 0
        ? `${capCount} ${capCount === 1 ? 'capability' : 'capabilities'}`
        : 'Details';

  const settingsContent =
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
    ) : undefined;

  const infoContent = (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-muted-foreground">
        <span>Layer: {plugin.layer}</span>
        <span>Priority: {plugin.priority}</span>
        {plugin.requires.length > 0 ? <span>Requires: {plugin.requires.join(', ')}</span> : null}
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
  );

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
        layout === 'table' ? (
          <PluginTableRow
            plugin={plugin}
            index={index}
            totalCount={totalCount}
            infoLabel={infoLabel}
            hasSettings={schemaProps.length > 0}
            confirmingUninstall={confirmingUninstall}
            busy={busy}
            onSetConfirming={setConfirmingUninstall}
            onMove={onMove}
            onUninstall={onUninstall}
            onToggle={onToggle}
            settingsContent={settingsContent}
            infoContent={infoContent}
          />
        ) : (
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
                <UninstallControl
                  plugin={plugin}
                  busy={busy}
                  confirming={confirmingUninstall}
                  tableLayout={false}
                  onSetConfirming={setConfirmingUninstall}
                  onUninstall={onUninstall}
                />
                <Switch
                  checked={plugin.enabled}
                  aria-label={`Toggle ${plugin.displayName}`}
                  className="ml-1"
                  disabled={busy}
                  onCheckedChange={(value) => void onToggle(plugin, value)}
                />
              </>
            }
            settingsContent={settingsContent}
            infoContent={infoContent}
          />
        )
      }
    />
  );
}

import { Alert, AlertDescription, Button, EmptyState, Overridable, Slot } from '@dirijen/web-sdk/ui';
import { ArrowLeft, Plus, PuzzlePiece, ShieldWarning, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../hooks/app-context.tsx';
import { PluginCard } from './plugin-card.tsx';
import { PluginInstallCard } from './plugin-install-card.tsx';
import { usePluginsManager } from './use-plugins-manager.ts';

export function PluginsManagerContent({ embedded = false }: { embedded?: boolean }) {
  const { client } = useApp();
  const manager = usePluginsManager(client);
  const [installOpen, setInstallOpen] = useState(false);
  const wasInstalling = useRef(false);

  // Auto-collapse the install drawer after a successful install clears the path.
  useEffect(() => {
    if (
      wasInstalling.current &&
      !manager.installing &&
      manager.installPath === '' &&
      manager.error === null
    ) {
      setInstallOpen(false);
    }
    wasInstalling.current = manager.installing;
  }, [manager.error, manager.installPath, manager.installing]);

  const showInstallPanel = installOpen || manager.installError !== null || manager.preview !== null;

  return (
    <Overridable
      id="settings.plugins"
      props={{ embedded, manager }}
      fallback={() => (
        <div data-slot="plugins-manager" className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3
                className={embedded ? 'text-ui-md font-semibold text-foreground' : 'text-ui-lg font-semibold'}
              >
                Plugins
              </h3>
              <p className="text-ui-xs text-muted-foreground">
                Install, order, configure, and isolate Dirijen extensions.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Slot id="plugins.actions" context={{ manager }} />
              <Button
                type="button"
                variant={showInstallPanel ? 'secondary' : 'outline'}
                size="sm"
                data-ui="plugins-toggle-install"
                onClick={() => {
                  if (showInstallPanel) {
                    setInstallOpen(false);
                    manager.resetInstall();
                  } else {
                    setInstallOpen(true);
                  }
                }}
                className="gap-1.5"
              >
                <Plus size={14} aria-hidden="true" />
                <span>Install</span>
              </Button>
              <Button
                type="button"
                variant={manager.browserSafeMode ? 'secondary' : 'outline'}
                size="sm"
                onClick={manager.toggleBrowserSafeMode}
                className="gap-1.5 text-muted-foreground hover:text-foreground"
              >
                <ShieldWarning size={14} aria-hidden="true" />
                <span>{manager.browserSafeMode ? 'Exit safe mode' : 'Safe mode'}</span>
              </Button>
            </div>
          </div>

          {manager.serverSafeMode || manager.browserSafeMode ? (
            <Alert variant="warning">
              <WarningCircle size={15} className="text-warning" aria-hidden="true" />
              <AlertDescription>
                Safe mode is active — non-builtin plugins are bypassed for this session.
              </AlertDescription>
            </Alert>
          ) : null}

          {manager.restartRequired ? (
            <Alert variant="warning" data-testid="plugins-restart-banner">
              <WarningCircle size={15} className="text-warning" aria-hidden="true" />
              <AlertDescription>
                A plugin contributing harness providers changed. Restart the Dirijen server to apply adapter
                changes.
              </AlertDescription>
            </Alert>
          ) : null}

          {manager.error ? (
            <Alert variant="destructive">
              <WarningCircle size={15} className="text-destructive" aria-hidden="true" />
              <AlertDescription>{manager.error}</AlertDescription>
            </Alert>
          ) : null}

          {showInstallPanel ? (
            <PluginInstallCard
              installPath={manager.installPath}
              installError={manager.installError}
              overwriteInstall={manager.overwriteInstall}
              preview={manager.preview}
              previewing={manager.previewing}
              installing={manager.installing}
              onInstallPathChange={manager.updateInstallPath}
              onInstallBlur={() => manager.setInstallTouched(true)}
              onOverwriteChange={manager.setOverwriteInstall}
              onRunInstall={manager.runInstall}
              onClose={() => {
                setInstallOpen(false);
                manager.resetInstall();
              }}
            />
          ) : null}

          <Slot id="plugins.above" context={{ manager }} />

          {manager.loading && manager.plugins.length > 0 ? (
            <p role="status" className="text-ui-2xs text-muted-foreground">
              Refreshing plugins…
            </p>
          ) : null}
          {manager.loading && manager.plugins.length === 0 ? (
            <p className="text-ui-sm text-muted-foreground">Loading plugins…</p>
          ) : null}

          {!manager.loading && manager.plugins.length === 0 ? (
            <div className="flex">
              <EmptyState
                variant="sheet"
                icon={<PuzzlePiece size={20} aria-hidden="true" />}
                title="No plugins installed"
                hint="Install a local Dirijen plugin directory to extend the workspace."
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setInstallOpen(true)}
                    className="min-h-9 gap-1.5 touch-or-compact:min-h-11"
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Install plugin…</span>
                  </Button>
                }
              />
            </div>
          ) : null}

          {manager.plugins.length > 0 ? (
            <div className="divide-y divide-border/70">
              {manager.plugins.map((plugin, index) => (
                <PluginCard
                  key={plugin.id}
                  plugin={plugin}
                  index={index}
                  totalCount={manager.plugins.length}
                  currentSettings={manager.draftSettings[plugin.id] ?? {}}
                  touchedSettings={manager.touchedSettings[plugin.id] ?? {}}
                  attempted={manager.attemptedSettings[plugin.id] === true}
                  saving={manager.savingSettingsId === plugin.id}
                  saved={manager.savedSettingsId === plugin.id}
                  busy={manager.busyId === plugin.id}
                  onMove={manager.movePlugin}
                  onUninstall={manager.uninstall}
                  onToggle={manager.toggle}
                  onSaveSettings={manager.saveSettings}
                  onSettingChange={manager.setSettingValue}
                  onSettingTouch={manager.markSettingTouched}
                />
              ))}
            </div>
          ) : null}

          <Slot id="plugins.below" context={{ manager }} />
        </div>
      )}
    />
  );
}

export function PluginsManagerPage({ onBack }: { onBack?: () => void }) {
  return (
    <div className="min-h-dvh bg-background pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] text-foreground">
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <PuzzlePiece size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <h1 className="text-ui-lg font-semibold">Extension settings</h1>
          </div>
          {onBack ? (
            <Button type="button" variant="secondary" size="sm" onClick={onBack} className="gap-1.5">
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back</span>
            </Button>
          ) : null}
        </div>
        <PluginsManagerContent />
      </div>
    </div>
  );
}

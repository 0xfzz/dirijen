import {
  Alert,
  AlertDescription,
  Button,
  EmptyState,
  ListFrame,
  Overridable,
  Slot,
} from '@dirijen/web-sdk/ui';
import { Plus, PuzzlePiece, ShieldWarning, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../hooks/app-context.tsx';
import { ManagerPageTemplate, StandalonePageTemplate } from '../templates/index.ts';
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
        <ManagerPageTemplate
          slot="plugins-manager"
          heading="Plugins"
          description="Install, order, configure, and isolate Dirijen extensions."
          embedded={embedded}
          actions={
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
          }
          banners={
            <>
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
                    A plugin contributing harness providers changed. Restart the Dirijen server to apply
                    adapter changes.
                  </AlertDescription>
                </Alert>
              ) : null}

              {manager.error ? (
                <Alert variant="destructive">
                  <WarningCircle size={15} className="text-destructive" aria-hidden="true" />
                  <AlertDescription>{manager.error}</AlertDescription>
                </Alert>
              ) : null}
            </>
          }
          installPanel={
            showInstallPanel ? (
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
            ) : null
          }
          toolbar={
            <>
              <Slot id="plugins.above" context={{ manager }} />
              {manager.loading && manager.plugins.length > 0 ? (
                <p role="status" className="text-ui-2xs text-muted-foreground">
                  Refreshing plugins…
                </p>
              ) : null}
              {manager.loading && manager.plugins.length === 0 ? (
                <p className="text-ui-sm text-muted-foreground">Loading plugins…</p>
              ) : null}
            </>
          }
          emptyState={
            !manager.loading && manager.plugins.length === 0 ? (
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
            ) : null
          }
          below={<Slot id="plugins.below" context={{ manager }} />}
        >
          {manager.plugins.length > 0 ? (
            <ListFrame variant="bare">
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
            </ListFrame>
          ) : null}
        </ManagerPageTemplate>
      )}
    />
  );
}

export function PluginsManagerPage({ onBack }: { onBack?: () => void }) {
  return (
    <StandalonePageTemplate
      icon={<PuzzlePiece size={18} aria-hidden="true" />}
      title="Extension settings"
      onBack={onBack}
    >
      <PluginsManagerContent />
    </StandalonePageTemplate>
  );
}

import { APP_NAME } from '@dirijen/web-sdk';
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
import { useApp } from '../hooks/app-context.tsx';
import { useInstallDrawer } from '../settings/install-drawer.ts';
import { ManagerPageTemplate, StandalonePageTemplate } from '../templates/index.ts';
import { PluginAgentAccess } from './agent-access/agent-access-panel.tsx';
import { PluginCard } from './plugin-card.tsx';
import { PluginInstallCard } from './plugin-install-card.tsx';
import { usePluginsManager } from './use-plugins-manager.ts';

export function PluginsManagerContent({ embedded = false }: { embedded?: boolean }) {
  const { client } = useApp();
  const manager = usePluginsManager(client);
  const drawer = useInstallDrawer({
    installing: manager.installing,
    installPath: manager.installPath,
    error: manager.error,
    preview: manager.preview,
    installError: manager.installError,
    showOnInstallError: true,
    onClose: manager.resetInstall,
  });
  const showInstallPanel = drawer.showInstallPanel;

  return (
    <Overridable
      id="settings.plugins"
      props={{ embedded, manager }}
      fallback={() => (
        <ManagerPageTemplate
          slot="plugins-manager"
          heading="Plugins"
          description={`Install, order, configure, and isolate ${APP_NAME} extensions.`}
          embedded={embedded}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Slot id="plugins.actions" context={{ manager }} />
              <Button
                type="button"
                variant={showInstallPanel ? 'secondary' : 'outline'}
                size="sm"
                data-ui="plugins-toggle-install"
                onClick={drawer.toggleInstall}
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
                    A plugin contributing harness providers changed. Restart the {APP_NAME} server to apply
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
                onClose={drawer.closeInstall}
              />
            ) : null
          }
          toolbar={
            <>
              <Slot id="plugins.above" context={{ manager }} />
              {manager.loading && manager.plugins.length > 0 ? (
                <p role="status" className="text-ui-xs text-muted-foreground">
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
                  hint={`Install a local ${APP_NAME} plugin directory to extend the workspace.`}
                  action={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={drawer.openInstall}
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
          below={
            <>
              <PluginAgentAccess api={client} />
              <Slot id="plugins.below" context={{ manager }} />
            </>
          }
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

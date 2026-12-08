import { Alert, AlertDescription, Button } from '@dirijen/web-sdk/ui';
import { ArrowLeft, PuzzlePiece, WarningCircle } from '@phosphor-icons/react';
import { useApp } from '../hooks/app-context.tsx';
import { PluginCard } from './plugin-card.tsx';
import { PluginInstallCard } from './plugin-install-card.tsx';
import { usePluginsManager } from './use-plugins-manager.ts';

export function PluginsManagerPage({ onBack }: { onBack?: () => void }) {
  const { client } = useApp();
  const manager = usePluginsManager(client);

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
            <Button type="button" variant="outline" size="sm" onClick={manager.toggleBrowserSafeMode}>
              {manager.browserSafeMode ? 'Exit browser safe mode' : 'Browser safe mode'}
            </Button>
            {onBack ? (
              <Button type="button" variant="secondary" size="sm" onClick={onBack} className="gap-1.5">
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Back</span>
              </Button>
            ) : null}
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

        <PluginInstallCard
          installPath={manager.installPath}
          installError={manager.installError}
          overwriteInstall={manager.overwriteInstall}
          preview={manager.preview}
          installing={manager.installing}
          onInstallPathChange={manager.updateInstallPath}
          onInstallBlur={() => manager.setInstallTouched(true)}
          onOverwriteChange={manager.setOverwriteInstall}
          onRunInstall={manager.runInstall}
        />

        {manager.loading ? <p className="text-ui-sm text-muted-foreground">Loading…</p> : null}

        <div className="grid gap-3">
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
              onMove={manager.movePlugin}
              onUninstall={manager.uninstall}
              onToggle={manager.toggle}
              onSaveSettings={manager.saveSettings}
              onSettingChange={manager.setSettingValue}
              onSettingTouch={manager.markSettingTouched}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

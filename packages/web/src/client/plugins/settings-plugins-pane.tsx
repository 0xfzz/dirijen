import {
  Alert,
  AlertDescription,
  Button,
  defineSurface,
  EmptyState,
  ListFrame,
  LoadingState,
  Switch,
} from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, WarningCircle } from '@phosphor-icons/react';
import { useApp } from '../hooks/app-context.tsx';
import { navigate } from '../router/use-route.ts';
import { useSettingsHost } from '../settings/settings-host.tsx';
import { SettingRow } from '../settings/settings-panes.tsx';
import { SettingsPaneTemplate } from '../templates/index.ts';
import { usePluginsManager } from './use-plugins-manager.ts';

export const PluginsSettingsPane = defineSurface('settings.plugins.pane', PluginsSettingsPaneView);

/**
 * Compact Plugins settings pane: enable/disable per installed plugin, with the full
 * manager (order, configuration, install, agent access) one click away.
 */
function PluginsSettingsPaneView() {
  const { client } = useApp();
  const { onClose } = useSettingsHost();
  const manager = usePluginsManager(client);

  const openManager = (): void => {
    onClose();
    navigate({ kind: 'plugins' });
  };

  return (
    <SettingsPaneTemplate title="Plugins" description="Installed workspace extensions.">
      {manager.error ? (
        <Alert variant="destructive">
          <WarningCircle size={15} className="text-destructive" aria-hidden="true" />
          <AlertDescription>{manager.error}</AlertDescription>
        </Alert>
      ) : null}
      {manager.restartRequired ? (
        <Alert variant="warning">
          <WarningCircle size={15} className="text-warning" aria-hidden="true" />
          <AlertDescription>Restart the server to apply plugin changes.</AlertDescription>
        </Alert>
      ) : null}
      <ListFrame variant="bare" className="bg-card pt-3">
        {manager.loading && manager.plugins.length === 0 ? (
          <LoadingState size="list" role="status" label="Loading plugins…" />
        ) : manager.plugins.length === 0 ? (
          <EmptyState variant="list" title="No plugins installed yet." />
        ) : (
          manager.plugins.map((plugin) => (
            <div key={plugin.id} data-plugin-id={plugin.id}>
              <SettingRow
                title={plugin.displayName}
                description={`v${plugin.version} · ${plugin.id}`}
                control={
                  <Switch
                    checked={plugin.enabled}
                    aria-label={`Toggle ${plugin.displayName}`}
                    disabled={manager.busyId === plugin.id}
                    onCheckedChange={(value) => void manager.toggle(plugin, value)}
                  />
                }
              />
            </div>
          ))
        )}
        <SettingRow
          title="Plugins manager"
          description="Install, order, configure, and isolate extensions."
          control={
            <Button type="button" variant="outline" size="sm" onClick={openManager} className="gap-1.5">
              <ArrowSquareOut size={14} aria-hidden="true" />
              <span>Open Plugins manager</span>
            </Button>
          }
        />
      </ListFrame>
    </SettingsPaneTemplate>
  );
}

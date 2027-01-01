import { APP_NAME } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  defineSurface,
  EmptyState,
  SegmentedControl,
  Skeleton,
  Slot,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, Plus, PuzzlePiece, ShieldWarning, WarningCircle } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { useApp } from '../hooks/app-context.tsx';
import { useInstallDrawer } from '../settings/install-drawer.ts';
import { ManagerPageTemplate, StandalonePageTemplate } from '../templates/index.ts';
import { PluginAgentAccess } from './agent-access/agent-access-panel.tsx';
import { PluginCard } from './plugin-card.tsx';
import { PluginInstallDialog } from './plugin-install-card.tsx';
import { usePluginsManager } from './use-plugins-manager.ts';

type PluginFilter = 'all' | 'active' | 'disabled';

function summarizePlugins(plugins: ReturnType<typeof usePluginsManager>['plugins'], filter: PluginFilter) {
  let active = 0;
  for (const plugin of plugins) {
    if (plugin.enabled) active += 1;
  }
  const counts = { all: plugins.length, active, disabled: plugins.length - active };
  const visible =
    filter === 'active'
      ? plugins.filter((p) => p.enabled)
      : filter === 'disabled'
        ? plugins.filter((p) => !p.enabled)
        : plugins;
  return { counts, visible };
}

function PluginsBanners({ manager }: { readonly manager: ReturnType<typeof usePluginsManager> }) {
  return (
    <>
      <Alert variant="warning" size="compact">
        <WarningCircle size={14} className="text-warning" aria-hidden="true" />
        <AlertDescription>
          {`Plugins that fail to load stay disabled until you restart ${APP_NAME}.`}
        </AlertDescription>
      </Alert>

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
            A plugin contributing harness providers changed. Restart the {APP_NAME} server to apply adapter
            changes.
          </AlertDescription>
        </Alert>
      ) : null}

      {manager.error ? (
        <Alert
          variant="destructive"
          action={
            <Button
              type="button"
              variant="outline"
              size="xs"
              responsiveTouch
              disabled={manager.loading}
              onClick={() => void manager.refresh()}
            >
              <ArrowsClockwise size={12} aria-hidden="true" />
              <span>Retry</span>
            </Button>
          }
        >
          <WarningCircle size={15} className="text-destructive" aria-hidden="true" />
          <AlertDescription>{manager.error}</AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

type PluginsManager = ReturnType<typeof usePluginsManager>;

const PluginsManagerContent = defineSurface('settings.plugins', PluginsManagerContentView);

/** Full Plugins manager body: load order, configuration, install, safe mode, agent access. */
function PluginsManagerContentView({ manager }: { readonly manager: PluginsManager }) {
  const { client } = useApp();
  const [filter, setFilter] = useState<PluginFilter>('all');
  const drawer = useInstallDrawer({
    installing: manager.installing,
    installPath: manager.installPath,
    error: manager.error,
    // An installed result keeps the dialog on its success view until the user closes it.
    preview: manager.preview ?? manager.installed,
    installError: manager.installError,
    showOnInstallError: true,
    onClose: manager.resetInstall,
  });
  const showInstallPanel = drawer.showInstallPanel;
  const { counts, visible: visiblePlugins } = useMemo(
    () => summarizePlugins(manager.plugins, filter),
    [filter, manager.plugins],
  );

  const renderCard = (plugin: (typeof visiblePlugins)[number]) => (
    <PluginCard
      key={plugin.id}
      plugin={plugin}
      index={manager.plugins.indexOf(plugin)}
      totalCount={manager.plugins.length}
      layout="table"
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
  );

  return (
    <>
      <ManagerPageTemplate
        slot="plugins-manager"
        heading="Installed plugins"
        description="Manage load order, configuration, capabilities, and isolated plugin runtimes."
        actions={
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <Slot id="plugins.actions" context={{ manager }} />
            <Button
              type="button"
              variant="outline"
              size="sm"
              responsiveTouch
              aria-label="Refresh plugins"
              disabled={manager.loading}
              onClick={() => void manager.refresh()}
              className="gap-1.5 text-muted-foreground hover:text-foreground"
            >
              <ArrowsClockwise size={14} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              responsiveTouch
              data-ui="plugins-toggle-install"
              onClick={drawer.toggleInstall}
              className="gap-1.5"
            >
              <Plus size={14} aria-hidden="true" />
              <span>Install plugin…</span>
            </Button>
            <Button
              type="button"
              variant={manager.browserSafeMode ? 'secondary' : 'outline'}
              size="sm"
              responsiveTouch
              onClick={manager.toggleBrowserSafeMode}
              className="gap-1.5 text-muted-foreground hover:text-foreground"
            >
              <ShieldWarning size={14} aria-hidden="true" />
              <span>{manager.browserSafeMode ? 'Exit safe mode' : 'Safe mode'}</span>
            </Button>
          </div>
        }
        banners={<PluginsBanners manager={manager} />}
        toolbar={
          <>
            <Slot id="plugins.above" context={{ manager }} />
            {manager.plugins.length > 0 ? (
              <SegmentedControl
                aria-label="Filter plugins by state"
                value={filter}
                onValueChange={setFilter}
                options={[
                  { value: 'all', label: `All (${counts.all})` },
                  { value: 'active', label: `Active (${counts.active})` },
                  { value: 'disabled', label: `Disabled (${counts.disabled})` },
                ]}
              />
            ) : null}
            {manager.loading && manager.plugins.length > 0 ? (
              <p role="status" className="type-caption text-muted-foreground">
                Refreshing plugins…
              </p>
            ) : null}
            {manager.loading && manager.plugins.length === 0 ? (
              <div role="status" aria-label="Loading plugins" className="space-y-2 py-2">
                {[0, 1, 2].map((key) => (
                  <Skeleton key={key} className="h-16 w-full rounded-lg" />
                ))}
              </div>
            ) : null}
          </>
        }
        emptyState={
          !manager.loading && manager.plugins.length === 0 ? (
            <div className="flex">
              <EmptyState
                className="max-w-none"
                variant="sheet"
                icon={<PuzzlePiece size={20} aria-hidden="true" />}
                title="No plugins installed"
                hint={`Install a local ${APP_NAME} plugin directory to extend the workspace.`}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    responsiveTouch
                    onClick={drawer.openInstall}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Install plugin…</span>
                  </Button>
                }
              />
            </div>
          ) : !manager.loading && visiblePlugins.length === 0 ? (
            <EmptyState
              variant="list"
              title={filter === 'active' ? 'No active plugins' : 'No disabled plugins'}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  responsiveTouch
                  onClick={() => setFilter('all')}
                >
                  Show all
                </Button>
              }
            />
          ) : null
        }
        below={
          <>
            <PluginAgentAccess api={client} />
            <Slot id="plugins.below" context={{ manager }} />
          </>
        }
      >
        {visiblePlugins.length > 0 ? (
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <div>{visiblePlugins.map(renderCard)}</div>
          </div>
        ) : null}
      </ManagerPageTemplate>

      <PluginInstallDialog
        open={showInstallPanel}
        onOpenChange={(next) => {
          if (!next) drawer.closeInstall();
        }}
        installPath={manager.installed?.path ?? manager.installPath}
        installError={manager.installError}
        overwriteInstall={manager.overwriteInstall}
        preview={manager.preview}
        previewing={manager.previewing}
        installing={manager.installing}
        existingVersion={manager.existingVersion}
        installed={manager.installed}
        onInstallPathChange={manager.updateInstallPath}
        onInstallBlur={() => manager.setInstallTouched(true)}
        onOverwriteChange={manager.setOverwriteInstall}
        onRunInstall={manager.runInstall}
        onClose={drawer.closeInstall}
      />
    </>
  );
}

export function PluginsManagerPage({ onBack }: { onBack?: () => void }) {
  const { client } = useApp();
  const manager = usePluginsManager(client);
  const { counts } = summarizePlugins(manager.plugins, 'all');
  return (
    <StandalonePageTemplate
      icon={<PuzzlePiece size={18} aria-hidden="true" />}
      title="Plugins"
      meta={
        manager.plugins.length === 0 ? null : (
          <Badge variant="success-subtle" size="sm" className="shrink-0 whitespace-nowrap">
            <span className="max-compact:hidden">{`${counts.active} active · ${counts.disabled} disabled`}</span>
            <span className="hidden max-compact:inline">{`${counts.active} active`}</span>
          </Badge>
        )
      }
      onBack={onBack}
      backLabel="Back to workspace"
      backShortLabel="Back"
      layout="workbench"
    >
      {/* A settings-style column; boards and browsers keep the full width, this list does not need it. */}
      <div className="mx-auto min-h-0 w-full max-w-180 flex-1 overflow-y-auto px-4 pt-5 pb-6 compact:px-8">
        <PluginsManagerContent manager={manager} />
      </div>
    </StandalonePageTemplate>
  );
}

import {
  Alert,
  AlertDescription,
  Button,
  defineSurface,
  ListFrame,
  Skeleton,
  Slot,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, WarningCircle } from '@phosphor-icons/react';
import { useApp } from '../hooks/app-context.tsx';
import { useInstallDrawer } from '../settings/install-drawer.ts';
import { ManagerPageTemplate } from '../templates/index.ts';
import { HarnessCard } from './harness-card.tsx';
import { HarnessInstallCard } from './harness-install-card.tsx';
import {
  HarnessesEmptyState,
  HarnessesInstallButton,
  HarnessesInstallGate,
} from './harnesses-empty-state.tsx';
import { useHarnessesManager } from './use-harnesses-manager.ts';

const HarnessesManagerSurface = defineSurface('settings.harnesses', HarnessesManagerView);

/**
 * Settings → Harnesses: the one place a harness is installed, configured,
 * re-loaded, and removed.
 *
 * The screen is data-driven end to end. It reads `/api/adapters/catalog`, renders
 * whatever icons and settings schemas each manifest declares, and calls the same
 * control-plane routes the CLI does — so a BYO harness and an installed wrapper are
 * indistinguishable here, and a plugin can wrap or replace the whole page.
 */
export function HarnessesManagerContent({ embedded = false }: { embedded?: boolean }) {
  const { client } = useApp();
  const manager = useHarnessesManager(client);
  const drawer = useInstallDrawer({
    installing: manager.installing,
    installPath: manager.installPath,
    error: manager.error,
    preview: manager.preview,
    onClose: () => manager.setPreview(null),
  });

  return <HarnessesManagerSurface embedded={embedded} manager={manager} drawer={drawer} />;
}

function HarnessesManagerView({
  embedded,
  manager,
  drawer,
}: {
  readonly embedded: boolean;
  readonly manager: ReturnType<typeof useHarnessesManager>;
  readonly drawer: ReturnType<typeof useInstallDrawer>;
}) {
  const showInstallPanel = drawer.showInstallPanel;
  return (
    <ManagerPageTemplate
      slot="harnesses-manager"
      heading="Harnesses"
      description="Installed, disabled, and failed harnesses — with live readiness and actions."
      embedded={embedded}
      actions={<Slot id="harnesses.actions" context={{ manager }} />}
      banners={
        manager.error !== null ? (
          <Alert variant="destructive">
            <WarningCircle size={15} aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 flex-1">{manager.error}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={manager.loading}
                onClick={() => void manager.refresh()}
                className="shrink-0 gap-1"
              >
                <ArrowsClockwise size={12} aria-hidden="true" />
                <span>Retry</span>
              </Button>
            </AlertDescription>
          </Alert>
        ) : null
      }
      installPanel={
        <HarnessesInstallGate open={showInstallPanel} error={manager.error}>
          <HarnessInstallCard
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
        </HarnessesInstallGate>
      }
      toolbar={
        <>
          <Slot id="harnesses.above" context={{ manager }} />
          {manager.loading && manager.harnesses.length > 0 ? (
            <p role="status" className="type-caption text-muted-foreground">
              Refreshing harnesses…
            </p>
          ) : null}
          {manager.loading && manager.harnesses.length === 0 ? (
            <div role="status" aria-label="Loading harnesses" className="space-y-2 py-2">
              {[0, 1, 2].map((key) => (
                <Skeleton key={key} className="h-16 w-full rounded-lg" />
              ))}
            </div>
          ) : null}
        </>
      }
      emptyState={
        !manager.loading && manager.harnesses.length === 0 ? (
          <HarnessesEmptyState error={manager.error} onOpenInstall={drawer.openInstall} />
        ) : null
      }
      below={<Slot id="harnesses.below" context={{ manager }} />}
    >
      {manager.harnesses.length > 0 ? (
        <div className="rounded-lg border border-border bg-card px-4 py-1">
          <ListFrame variant="bare" data-ui="harnesses-list">
            {manager.harnesses.map((harness) => (
              <HarnessCard
                key={harness.id}
                harness={harness}
                currentSettings={manager.draftSettings[harness.id] ?? {}}
                touchedSettings={manager.touchedSettings[harness.id] ?? {}}
                attempted={manager.attemptedSettings[harness.id] === true}
                busy={manager.busyId === harness.id}
                saving={manager.savingSettingsId === harness.id}
                saved={manager.savedSettingsId === harness.id}
                onToggle={manager.toggle}
                onReload={manager.reload}
                onProbe={manager.probe}
                onUninstall={manager.uninstall}
                onSaveSettings={manager.saveSettings}
                onSettingChange={manager.setSetting}
                onSettingTouch={manager.markSettingTouched}
              />
            ))}
          </ListFrame>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3.5">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-ui-sm font-medium text-foreground">Bring your own harness</p>
              <p className="mt-1 type-caption text-muted-foreground">
                Point Dirijen at a local CLI or adapter package; preview settings schema and capabilities
                before install.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Refresh harnesses"
                title="Refresh harnesses"
                onClick={() => void manager.refresh()}
              >
                <ArrowsClockwise size={14} aria-hidden="true" />
              </Button>
              <HarnessesInstallButton
                error={manager.error}
                secondary={showInstallPanel}
                onClick={drawer.toggleInstall}
              />
            </div>
          </div>
        </div>
      ) : null}
    </ManagerPageTemplate>
  );
}

import {
  Alert,
  AlertDescription,
  Button,
  EmptyState,
  ListFrame,
  Overridable,
  Slot,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, Plus, SquaresFour, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../hooks/app-context.tsx';
import { ManagerPageTemplate } from '../templates/index.ts';
import { HarnessCard } from './harness-card.tsx';
import { HarnessInstallCard } from './harness-install-card.tsx';
import { useHarnessesManager } from './use-harnesses-manager.ts';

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
  const [installOpen, setInstallOpen] = useState(false);
  const wasInstalling = useRef(false);

  // Close the install panel once a successful install clears the path, exactly
  // like the plugins manager behaves.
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

  const showInstallPanel = installOpen || manager.preview !== null;

  return (
    <Overridable
      id="settings.harnesses"
      props={{ embedded, manager }}
      fallback={() => (
        <ManagerPageTemplate
          slot="harnesses-manager"
          heading="Harnesses"
          description="Install and configure the coding harnesses this host can run. Changes apply immediately — no restart."
          embedded={embedded}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Slot id="harnesses.actions" context={{ manager }} />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Refresh harnesses"
                onClick={() => void manager.refresh()}
                className="gap-1.5 text-muted-foreground hover:text-foreground"
              >
                <ArrowsClockwise size={14} aria-hidden="true" />
                <span>Refresh</span>
              </Button>
              <Button
                type="button"
                variant={showInstallPanel ? 'secondary' : 'outline'}
                size="sm"
                data-ui="harnesses-toggle-install"
                onClick={() => {
                  if (showInstallPanel) {
                    setInstallOpen(false);
                    manager.setPreview(null);
                  } else {
                    setInstallOpen(true);
                  }
                }}
                className="gap-1.5"
              >
                <Plus size={14} aria-hidden="true" />
                <span>Install</span>
              </Button>
            </div>
          }
          banners={
            manager.error !== null ? (
              <Alert variant="destructive">
                <WarningCircle size={16} aria-hidden="true" />
                <AlertDescription>{manager.error}</AlertDescription>
              </Alert>
            ) : null
          }
          installPanel={
            showInstallPanel ? (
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
                onClose={() => {
                  setInstallOpen(false);
                  manager.setPreview(null);
                }}
              />
            ) : null
          }
          toolbar={
            <>
              <Slot id="harnesses.above" context={{ manager }} />
              {manager.loading && manager.harnesses.length > 0 ? (
                <p role="status" className="text-ui-2xs text-muted-foreground">
                  Refreshing harnesses…
                </p>
              ) : null}
              {manager.loading && manager.harnesses.length === 0 ? (
                <p className="text-ui-xs text-muted-foreground">Loading harnesses…</p>
              ) : null}
            </>
          }
          emptyState={
            !manager.loading && manager.harnesses.length === 0 ? (
              <EmptyState
                variant="sheet"
                icon={<SquaresFour size={18} aria-hidden="true" />}
                title="No harnesses installed"
                hint="Install a harness package or point at a directory that exports createAdapter()."
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setInstallOpen(true)}
                    className="min-h-9 gap-1.5 touch-or-compact:min-h-11"
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Install a harness</span>
                  </Button>
                }
              />
            ) : null
          }
          below={<Slot id="harnesses.below" context={{ manager }} />}
        >
          {manager.harnesses.length > 0 ? (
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
          ) : null}
        </ManagerPageTemplate>
      )}
    />
  );
}

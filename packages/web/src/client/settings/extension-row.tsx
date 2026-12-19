import { Alert, AlertDescription, Button, StatusBadge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, SlidersHorizontal, WarningCircle } from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';

export type ExtensionStatusTone = 'success' | 'warning' | 'danger' | 'neutral';
export type ExtensionExpandedSection = 'settings' | 'info' | null;

export interface ExtensionRowProps {
  readonly dataPluginId?: string | undefined;
  readonly dataHarnessId?: string | undefined;
  readonly icon?: ReactNode | undefined;
  readonly title: string;
  readonly subtitle: string;
  readonly statusLabel: string;
  readonly statusTone: ExtensionStatusTone;
  readonly settingsLabel?: string | undefined;
  readonly infoLabel?: string | undefined;
  readonly actions?: ReactNode | undefined;
  readonly error?: string | null | undefined;
  readonly defaultSection?: ExtensionExpandedSection | undefined;
  readonly settingsContent?: ReactNode | undefined;
  readonly infoContent?: ReactNode | undefined;
}

/**
 * Clean flat row item for Settings lists (Plugins, Harnesses) matching
 * General/Appearance `SettingRow` density, with separate collapsed-by-default
 * "Configure" (settings) and "Permissions/Info" disclosures.
 */
export function ExtensionRow({
  dataPluginId,
  dataHarnessId,
  icon,
  title,
  subtitle,
  statusLabel,
  statusTone,
  settingsLabel = 'Configure',
  infoLabel = 'Details',
  actions,
  error,
  defaultSection = null,
  settingsContent,
  infoContent,
}: ExtensionRowProps) {
  const [openSection, setOpenSection] = useState<ExtensionExpandedSection>(defaultSection);

  const toggleSection = (section: Exclude<ExtensionExpandedSection, null>): void => {
    setOpenSection((prev) => (prev === section ? null : section));
  };

  return (
    <div
      data-plugin-id={dataPluginId}
      data-harness-id={dataHarnessId}
      className="py-3.5 first:pt-0 last:pb-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5 compact:flex-nowrap compact:gap-3">
        <div className="flex min-w-0 flex-1 basis-56 items-start gap-2.5">
          {icon ? <div className="mt-0.5 shrink-0">{icon}</div> : null}
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="truncate text-ui-sm font-medium text-foreground">{title}</span>
              <StatusBadge tone={statusTone} size="sm" className="shrink-0">
                {statusLabel}
              </StatusBadge>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-xs text-muted-foreground">
              <span className="truncate">{subtitle}</span>
              {settingsContent ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-ui="extension-toggle-settings"
                  aria-expanded={openSection === 'settings'}
                  onClick={() => toggleSection('settings')}
                  className="h-5 gap-1 px-1.5 text-ui-2xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:h-7 touch-or-compact:text-ui-xs"
                >
                  <SlidersHorizontal size={11} aria-hidden="true" />
                  <span>{settingsLabel}</span>
                </Button>
              ) : null}
              {infoContent ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-ui="extension-toggle-info"
                  aria-expanded={openSection === 'info'}
                  onClick={() => toggleSection('info')}
                  className="h-5 gap-0.5 px-1.5 text-ui-2xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:h-7 touch-or-compact:text-ui-xs"
                >
                  <CaretRight
                    size={11}
                    aria-hidden="true"
                    className={cn('transition-transform', openSection === 'info' && 'rotate-90')}
                  />
                  <span>{infoLabel}</span>
                </Button>
              ) : null}
            </div>
          </div>
        </div>
        {actions ? (
          <div className="flex shrink-0 items-center gap-1 coarse:gap-3 max-compact:ml-auto">{actions}</div>
        ) : null}
      </div>

      {error ? (
        <Alert variant="destructive" size="compact" className="mt-2.5">
          <WarningCircle size={14} className="text-destructive" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {openSection === 'settings' && settingsContent ? (
        <div className="mt-3 rounded-md border border-border bg-surface-panel px-3.5 py-3">
          {settingsContent}
        </div>
      ) : null}

      {openSection === 'info' && infoContent ? (
        <div className="mt-3 space-y-2.5 rounded-md border border-border bg-surface-panel px-3.5 py-3">
          {infoContent}
        </div>
      ) : null}
    </div>
  );
}

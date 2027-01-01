import { Button, defineSurface, StatusBadge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, SlidersHorizontal } from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';
import type { ExtensionStatusTone } from '../settings/extension-row.tsx';

export interface HarnessRowProps {
  readonly harnessId: string;
  readonly icon: ReactNode;
  readonly title: string;
  /** One honest line: what the harness is, or why it is not ready. */
  readonly description: string;
  readonly statusLabel: string;
  readonly statusTone: ExtensionStatusTone;
  /** The status-dependent primary action (Probe, Retry probe, Enable). */
  readonly primaryAction: ReactNode;
  /** Secondary actions shown beside the primary one (Reload). */
  readonly secondaryActions?: ReactNode | undefined;
  readonly toggle: ReactNode;
  readonly settingsContent?: ReactNode | undefined;
  readonly infoContent?: ReactNode | undefined;
  readonly settingsLabel: string;
}

export const HarnessRow = defineSurface('harnesses.row', HarnessRowView);

/**
 * One managed harness in the Settings list: identity and status on the left,
 * its readiness action and enable switch on the right. Configuration and the
 * detail panel (including uninstall) tuck behind disclosures so the row stays
 * scannable.
 */
function HarnessRowView({
  harnessId,
  icon,
  title,
  description,
  statusLabel,
  statusTone,
  primaryAction,
  secondaryActions,
  toggle,
  settingsContent,
  infoContent,
  settingsLabel,
}: HarnessRowProps) {
  const [openSection, setOpenSection] = useState<'settings' | 'info' | null>(null);
  const toggleSection = (section: 'settings' | 'info'): void => {
    setOpenSection((prev) => (prev === section ? null : section));
  };

  return (
    <div data-harness-id={harnessId} className="py-3.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
          <div className="mt-0.5 shrink-0">{icon}</div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ui-sm font-medium text-foreground">{title}</span>
              <StatusBadge tone={statusTone} size="sm">
                {statusLabel}
              </StatusBadge>
            </div>
            <p className="type-caption text-muted-foreground">{description}</p>
            <div className="flex flex-wrap items-center gap-1 text-ui-xs text-muted-foreground">
              {settingsContent ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-ui="extension-toggle-settings"
                  aria-expanded={openSection === 'settings'}
                  onClick={() => toggleSection('settings')}
                  className="h-6 gap-1 px-1.5 font-medium touch-or-compact:h-7"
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
                  className="h-6 gap-0.5 px-1.5 font-medium touch-or-compact:h-7"
                >
                  <CaretRight
                    size={11}
                    aria-hidden="true"
                    className={cn('transition-transform', openSection === 'info' && 'rotate-90')}
                  />
                  <span>Details</span>
                </Button>
              ) : null}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 max-compact:ml-auto">
          {primaryAction}
          {secondaryActions}
          <div className="ml-1">{toggle}</div>
        </div>
      </div>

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

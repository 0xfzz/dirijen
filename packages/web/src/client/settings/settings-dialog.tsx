import { settingsSectionExtensionPoint } from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import {
  Button,
  Dialog,
  DialogClose,
  DialogHeader,
  DialogTitle,
  Overridable,
  PluginErrorBoundary,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { PuzzlePiece } from '@phosphor-icons/react';
import { useState } from 'react';
import { ensureBuiltinSettingsSections } from './sections.tsx';
import { SettingsHostProvider } from './settings-host.tsx';

export type { BuiltinSettingsSectionId } from './sections.tsx';

import type { BuiltinSettingsSectionId } from './sections.tsx';

export type SettingsSectionId = BuiltinSettingsSectionId | (string & {});

interface SettingsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly activeSection: SettingsSectionId;
  readonly onSectionChange: (section: SettingsSectionId) => void;
  readonly sessionId?: string | undefined;
  readonly onLogout?: (() => void) | undefined;
  readonly onOpenGallery?: (() => void) | undefined;
}

// Registered once per process, before the first dialog render.
ensureBuiltinSettingsSections();

/**
 * Unified 2-column native Settings modal (`⌘,`).
 *
 * Every category — built-in or contributed — is one `settings.section`
 * contribution, so there is a single nav loop and a single body render. A plugin
 * can wrap, reorder, or replace a built-in by contributing the same id at a higher
 * layer, without the dialog knowing any category by name.
 */
export function SettingsDialog({
  open,
  onOpenChange,
  activeSection,
  onSectionChange,
  sessionId,
  onLogout,
  onOpenGallery,
}: SettingsDialogProps) {
  const sections = useExtensionContributions(settingsSectionExtensionPoint);
  const [uncontrolled, setUncontrolled] = useState<SettingsSectionId>('general');

  const selected = sections.find((entry) => entry.id === activeSection);
  const fallback = sections[0];
  const resolved = selected ?? fallback;
  const resolvedId: SettingsSectionId = resolved?.id ?? uncontrolled;

  const choose = (id: string): void => {
    setUncontrolled(id);
    onSectionChange(id);
  };

  return (
    <Overridable
      id="dialog.settings"
      props={{
        open,
        onOpenChange,
        activeSection: resolvedId,
        onSectionChange,
        sessionId,
        onOpenGallery,
      }}
      fallback={() => (
        <Dialog
          open={open}
          onOpenChange={onOpenChange}
          size="wide"
          aria-label="Settings"
          data-slot="settings-dialog"
          className="max-h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] max-compact:h-auto max-compact:max-h-[calc(var(--app-viewport-height,100dvh)-32px)]"
        >
          <DialogHeader className="h-11 py-0">
            <DialogTitle className="text-ui-xl compact:text-ui-md font-semibold">Settings</DialogTitle>
            <DialogClose label="Close settings" onClick={() => onOpenChange(false)} />
          </DialogHeader>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden compact:flex-row">
            <nav
              aria-label="Settings categories"
              data-ui="settings-nav"
              className="flex shrink-0 flex-nowrap gap-1 overflow-x-auto border-b border-border bg-sidebar/60 p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-compact:overflow-y-hidden max-compact:touch-pan-x max-compact:[mask-image:linear-gradient(to_right,black_calc(100%-0.75rem),transparent)] compact:w-48 compact:flex-col compact:overflow-x-hidden compact:overflow-y-auto compact:border-r compact:border-b-0"
            >
              {sections.map((entry) => {
                const active = resolvedId === entry.id;
                return (
                  <Button
                    key={entry.id}
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-ui={`settings-nav-${entry.id}`}
                    data-layer={entry.layer}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => choose(entry.id)}
                    className={cn(
                      'h-8 shrink-0 justify-start gap-2 rounded-md px-2.5 text-ui-sm font-normal max-compact:h-9',
                      active
                        ? 'bg-sidebar-accent font-medium text-foreground hover:bg-sidebar-accent'
                        : 'text-muted-foreground hover:bg-sidebar-accent/55 hover:text-foreground',
                    )}
                  >
                    <span className="shrink-0">
                      {entry.spec.icon ?? <PuzzlePiece size={15} aria-hidden="true" />}
                    </span>
                    <span className="truncate">{entry.spec.title}</span>
                  </Button>
                );
              })}
            </nav>

            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-5 touch-or-compact:p-4">
              {resolved === undefined ? null : (
                <SettingsHostProvider
                  value={{
                    sessionId,
                    onClose: () => onOpenChange(false),
                    ...(onLogout === undefined ? {} : { onLogout }),
                    ...(onOpenGallery === undefined ? {} : { onOpenGallery }),
                  }}
                >
                  <PluginErrorBoundary
                    pluginId={resolved.pluginId}
                    resetKey={`${resolved.pluginId}:${resolved.id}`}
                  >
                    {renderWithPluginSdk(resolved.sdk, resolved.spec.render({ sessionId }))}
                  </PluginErrorBoundary>
                </SettingsHostProvider>
              )}
            </div>
          </div>
        </Dialog>
      )}
    />
  );
}

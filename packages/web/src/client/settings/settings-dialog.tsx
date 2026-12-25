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
  ScrollArea,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { PuzzlePiece } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_SETTINGS_SECTION_ID,
  type SettingsSectionId,
  settingsSectionSelected,
} from '../lib/settings-sections.ts';
import { ensureBuiltinSettingsSections } from './sections.tsx';
import { SettingsHostProvider } from './settings-host.tsx';

export type { SettingsSectionId } from '../lib/settings-sections.ts';
export type { BuiltinSettingsSectionId } from './sections.tsx';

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
  const [uncontrolled, setUncontrolled] = useState<SettingsSectionId>(DEFAULT_SETTINGS_SECTION_ID);

  const resolved = settingsSectionSelected(sections, activeSection);
  const resolvedId: SettingsSectionId = resolved?.id ?? uncontrolled;

  const choose = (id: string): void => {
    setUncontrolled(id);
    onSectionChange(id);
  };
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const navButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    void resolvedId;
    if (bodyScrollRef.current !== null) {
      bodyScrollRef.current.scrollTop = 0;
    }
    navButtonsRef.current.get(resolvedId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [resolvedId]);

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
          className="h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] max-h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] max-compact:h-[calc(var(--app-viewport-height,100dvh)-max(0.75rem,env(safe-area-inset-top)))] max-compact:max-h-[calc(var(--app-viewport-height,100dvh)-max(0.75rem,env(safe-area-inset-top)))]"
        >
          <DialogHeader className="h-11 py-0">
            <DialogTitle className="text-ui-xl compact:text-ui-md font-semibold">Settings</DialogTitle>
            <DialogClose label="Close settings" onClick={() => onOpenChange(false)} />
          </DialogHeader>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden compact:flex-row">
            <nav
              aria-label="Settings categories"
              data-ui="settings-nav"
              onKeyDown={(event) => {
                if (
                  event.key !== 'ArrowDown' &&
                  event.key !== 'ArrowUp' &&
                  event.key !== 'ArrowRight' &&
                  event.key !== 'ArrowLeft' &&
                  event.key !== 'Home' &&
                  event.key !== 'End'
                ) {
                  return;
                }
                const buttons = sections
                  .map((entry) => navButtonsRef.current.get(entry.id))
                  .filter((button): button is HTMLButtonElement => button !== undefined && !button.disabled);
                if (buttons.length === 0) return;
                event.preventDefault();
                const currentIndex = buttons.indexOf(event.target as HTMLButtonElement);
                let nextIndex = 0;
                if (event.key === 'Home') nextIndex = 0;
                else if (event.key === 'End') nextIndex = buttons.length - 1;
                else if (event.key === 'ArrowDown' || event.key === 'ArrowRight')
                  nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % buttons.length;
                else nextIndex = currentIndex <= 0 ? buttons.length - 1 : currentIndex - 1;
                const next = buttons[nextIndex];
                if (next !== undefined) {
                  next.focus();
                  next.click();
                }
              }}
              className="flex shrink-0 flex-nowrap gap-1 overflow-x-auto border-b border-border bg-sidebar/60 p-2 scrollbar-none [&::-webkit-scrollbar]:hidden max-compact:overflow-y-hidden max-compact:touch-pan-x max-compact:scroll-fade-r compact:w-48 compact:flex-col compact:overflow-x-hidden compact:overflow-y-auto compact:border-r compact:border-b-0"
            >
              {sections.map((entry) => {
                const active = resolvedId === entry.id;
                return (
                  <Button
                    key={entry.id}
                    ref={(node) => {
                      if (node === null) navButtonsRef.current.delete(entry.id);
                      else navButtonsRef.current.set(entry.id, node);
                    }}
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-ui={`settings-nav-${entry.id}`}
                    data-layer={entry.layer}
                    aria-current={active ? 'page' : undefined}
                    tabIndex={active ? 0 : -1}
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

            <ScrollArea
              viewportRef={bodyScrollRef}
              className="min-h-0 min-w-0 flex-1 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] touch-or-compact:p-4 touch-or-compact:pb-[max(1rem,env(safe-area-inset-bottom))]"
            >
              {resolved === undefined ? null : (
                <SettingsHostProvider
                  value={{
                    sessionId,
                    onClose: () => onOpenChange(false),
                    openSettings: choose,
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
            </ScrollArea>
          </div>
        </Dialog>
      )}
    />
  );
}

import { settingsSectionExtensionPoint } from '@dirijen/web-sdk/client';
import { useMediaQuery } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { Dialog, defineSurface, PluginErrorBoundary, ScrollArea } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_SETTINGS_SECTION_ID,
  type SettingsSectionId,
  settingsSectionSelected,
} from '../lib/settings-sections.ts';
import { ensureBuiltinSettingsSections } from './sections.tsx';
import { SettingsHostProvider } from './settings-host.tsx';
import { SettingsNav, SettingsSearch } from './settings-nav.tsx';
import { SettingsTitleBar } from './settings-title-bar.tsx';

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

/** Below the tablet width the dialog is a two-level list, not tabs beside a body. */
const PHONE_SETTINGS_QUERY = '(max-width: 767px)';

// Registered once per process, before the first dialog render.
ensureBuiltinSettingsSections();

export const SettingsDialog = defineSurface('dialog.settings', SettingsDialogView);

/**
 * Unified 2-column native Settings modal (`⌘,`).
 *
 * Every category — built-in or contributed — is one `settings.section`
 * contribution, so there is a single nav loop and a single body render. A plugin
 * can wrap, reorder, or replace a built-in by contributing the same id at a higher
 * layer, without the dialog knowing any category by name.
 */
function SettingsDialogView({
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
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLowerCase();
  const filteredSections =
    normalizedQuery === ''
      ? sections
      : sections.filter((entry) => entry.spec.title.toLowerCase().includes(normalizedQuery));

  const resolved = settingsSectionSelected(sections, activeSection);
  const resolvedId: SettingsSectionId = resolved?.id ?? uncontrolled;

  // Phones push: a section list, then one section with a way back. A deep link
  // to a specific section opens straight on it.
  const phone = useMediaQuery(PHONE_SETTINGS_QUERY);
  const [pushed, setPushed] = useState(false);
  useEffect(() => {
    if (open) setPushed(activeSection !== DEFAULT_SETTINGS_SECTION_ID);
  }, [activeSection, open]);
  const showList = !phone || !pushed;
  const drilledIn = phone && pushed;
  const showBody = !phone || pushed;

  const choose = (id: string): void => {
    setUncontrolled(id);
    onSectionChange(id);
    setPushed(true);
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
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      aria-label="Settings"
      data-slot="settings-dialog"
      className="w-238 max-w-full h-[min(600px,calc(var(--app-viewport-height,100dvh)-32px))] max-h-[min(600px,calc(var(--app-viewport-height,100dvh)-32px))] max-compact:h-[calc(var(--app-viewport-height,100dvh)-max(0.75rem,env(safe-area-inset-top)))] max-compact:max-h-[calc(var(--app-viewport-height,100dvh)-max(0.75rem,env(safe-area-inset-top)))]"
    >
      <SettingsTitleBar
        title={drilledIn ? (resolved?.spec.title ?? 'Settings') : 'Settings'}
        phone={phone}
        onBack={drilledIn ? () => setPushed(false) : undefined}
        onClose={() => onOpenChange(false)}
      />

      <div
        hidden={!showList}
        className={cn(
          'shrink-0 p-2.5 compact:hidden',
          phone ? 'px-3 pt-0 pb-2' : 'border-b border-border bg-sidebar',
        )}
      >
        <SettingsSearch query={query} onQueryChange={setQuery} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden compact:flex-row">
        <SettingsNav
          sections={filteredSections}
          activeId={resolvedId}
          phone={phone}
          visible={showList}
          query={query}
          onQueryChange={setQuery}
          navButtonsRef={navButtonsRef}
          onChoose={choose}
        />

        <ScrollArea
          viewportRef={bodyScrollRef}
          data-settings-drilldown={drilledIn ? '' : undefined}
          className={cn(
            'min-h-0 min-w-0 flex-1 px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] touch-or-compact:p-4 touch-or-compact:pb-[max(1rem,env(safe-area-inset-bottom))]',
            !showBody && 'hidden',
          )}
        >
          {resolved === undefined || !showBody ? null : (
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
  );
}

/**
 * Single shell chrome controller: owns drawer visibility/dismissal rules,
 * dialog state composition, inspector tab/ref state, focus restoration, and
 * settings-dialog navigation. `shell.tsx` composes this hook instead of
 * duplicating compact-transition or dialog-dismissal effects.
 */

import type { ShellLayout } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS_SECTION_ID, type SettingsSectionId } from '../lib/settings-sections.ts';
import type { InspectorTab } from '../panels/detail-panel.tsx';
import { shouldDismissShellDrawers } from './shell-chrome-policy.ts';
import { browserShellDomAdapter, type ShellDomAdapter } from './shell-dom.ts';
import { useShellDialogs } from './use-shell-dialogs.ts';
import { useShellLayout } from './use-shell-layout.ts';

export interface ShellChromeOptions {
  readonly compact: boolean;
  readonly layout: ShellLayout | null;
  readonly remember: (next: ShellLayout) => void;
  readonly initialSettingsTab: SettingsSectionId | undefined;
  readonly paneDialogOpen: boolean;
  /** Optional DOM adapter injection for tests/non-DOM renderers. */
  readonly dom?: ShellDomAdapter | undefined;
}

export function useShellChrome({
  compact,
  layout,
  remember,
  initialSettingsTab,
  paneDialogOpen,
  dom = browserShellDomAdapter,
}: ShellChromeOptions) {
  const {
    sessionsOpen,
    setSessionsOpen,
    detailOpen,
    setDetailOpen,
    detailMaximized,
    setDetailMaximized,
    groupRef,
    defaultLayout,
    onLayoutChanged,
    onResetSessions,
    onKeyboardSessionsStep,
    onResetDetail,
    onKeyboardDetailStep,
  } = useShellLayout({ compact, layout, remember });

  const dialogs = useShellDialogs({ initialSettingsTab, paneDialogOpen });
  const [detailTab, setDetailTab] = useState<InspectorTab>('overview');
  const inspectorStateRef = useRef({ open: detailOpen, tab: detailTab });

  // Keep command handlers reading fresh inspector state without writing refs
  // during render or making command registration depend on the mutation.
  useEffect(() => {
    inspectorStateRef.current = { open: detailOpen, tab: detailTab };
  }, [detailOpen, detailTab]);

  const dismissDrawers = useCallback((): void => {
    setSessionsOpen(false);
    setDetailOpen(false);
    setDetailMaximized(false);
  }, [setDetailMaximized, setDetailOpen, setSessionsOpen]);

  // One owner for both compact drawer rules: wide -> compact closes any open
  // drawers, and opening any dialog on compact dismisses modal drawer sheets so
  // two top-layer overlays never stack.
  const prevCompactRef = useRef(compact);
  useEffect(() => {
    const wasCompact = prevCompactRef.current;
    prevCompactRef.current = compact;
    if (shouldDismissShellDrawers(compact, wasCompact, dialogs.anyDialogOpen)) {
      dismissDrawers();
    }
  }, [compact, dialogs.anyDialogOpen, dismissDrawers]);

  // After a drawer closes, restore focus to the main reading surface only when
  // the previous focus target disappeared with the sheet.
  const prevPanelsOpenRef = useRef({ sessionsOpen, detailOpen });
  useEffect(() => {
    const prev = prevPanelsOpenRef.current;
    prevPanelsOpenRef.current = { sessionsOpen, detailOpen };
    const closedSidebar = prev.sessionsOpen && !sessionsOpen;
    const closedDetail = prev.detailOpen && !detailOpen;
    if (!closedSidebar && !closedDetail) return;
    const restore = (): void => {
      dom.restoreFocusFallback();
    };
    if (typeof requestAnimationFrame !== 'function') {
      restore();
      return;
    }
    const frame = requestAnimationFrame(restore);
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    };
  }, [detailOpen, dom, sessionsOpen]);

  const openDetailDrawer = useCallback(
    (tab: InspectorTab): void => {
      if (compact) {
        setSessionsOpen(false);
        setDetailMaximized(false);
      }
      setDetailTab(tab);
      setDetailOpen(true);
    },
    [compact, setDetailMaximized, setDetailOpen, setSessionsOpen],
  );

  const closeDetailDrawer = useCallback((): void => {
    setDetailOpen(false);
    setDetailMaximized(false);
  }, [setDetailMaximized, setDetailOpen]);

  const openSessionsDrawer = useCallback((): void => {
    if (compact) setDetailOpen(false);
    setDetailMaximized(false);
    setSessionsOpen(true);
  }, [compact, setDetailMaximized, setDetailOpen, setSessionsOpen]);

  const openSettingsSection = useCallback(
    (section: SettingsSectionId = DEFAULT_SETTINGS_SECTION_ID): void => {
      if (compact) dismissDrawers();
      dialogs.setSettingsDialog({ open: true, tab: section });
    },
    [compact, dialogs.setSettingsDialog, dismissDrawers],
  );

  return {
    ...dialogs,
    openSettingsSection,
    sessionsOpen,
    setSessionsOpen,
    detailOpen,
    setDetailOpen,
    detailMaximized,
    setDetailMaximized,
    detailTab,
    setDetailTab,
    inspectorStateRef,
    groupRef,
    defaultLayout,
    onLayoutChanged,
    onResetSessions,
    onKeyboardSessionsStep,
    onResetDetail,
    onKeyboardDetailStep,
    dismissDrawers,
    openDetailDrawer,
    closeDetailDrawer,
    openSessionsDrawer,
  };
}

export type ShellChromeController = ReturnType<typeof useShellChrome>;

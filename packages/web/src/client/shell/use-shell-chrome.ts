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
  readonly sidebarOverlay: boolean;
  readonly inspectorOverlay: boolean;
  readonly layout: ShellLayout | null;
  readonly remember: (next: ShellLayout) => void;
  readonly initialSettingsTab: SettingsSectionId | undefined;
  readonly paneDialogOpen: boolean;
  /** Optional DOM adapter injection for tests/non-DOM renderers. */
  readonly dom?: ShellDomAdapter | undefined;
}

export function useShellChrome({
  sidebarOverlay,
  inspectorOverlay,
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
  } = useShellLayout({ sidebarOverlay, inspectorOverlay, layout, remember });

  const dialogs = useShellDialogs({ initialSettingsTab, paneDialogOpen });
  const [detailTab, setDetailTab] = useState<InspectorTab>('overview');
  const inspectorStateRef = useRef({ open: detailOpen, tab: detailTab });

  // Keep command handlers reading fresh inspector state without writing refs
  // during render or making command registration depend on the mutation.
  useEffect(() => {
    inspectorStateRef.current = { open: detailOpen, tab: detailTab };
  }, [detailOpen, detailTab]);

  const closeSessions = useCallback((): void => setSessionsOpen(false), [setSessionsOpen]);

  const closeDetailDrawer = useCallback((): void => {
    setDetailOpen(false);
    setDetailMaximized(false);
  }, [setDetailMaximized, setDetailOpen]);

  // Closes whatever is a modal overlay right now; docked panels are left alone.
  const dismissDrawers = useCallback((): void => {
    if (sidebarOverlay) closeSessions();
    if (inspectorOverlay) closeDetailDrawer();
  }, [closeDetailDrawer, closeSessions, inspectorOverlay, sidebarOverlay]);

  // One owner for both overlay rules: a side that just became an overlay starts
  // closed, and opening any dialog dismisses overlay sheets so two top-layer
  // surfaces never stack.
  const prevOverlayRef = useRef({ sidebarOverlay, inspectorOverlay });
  useEffect(() => {
    const was = prevOverlayRef.current;
    prevOverlayRef.current = { sidebarOverlay, inspectorOverlay };
    if (shouldDismissShellDrawers(sidebarOverlay, was.sidebarOverlay, dialogs.anyDialogOpen)) closeSessions();
    if (shouldDismissShellDrawers(inspectorOverlay, was.inspectorOverlay, dialogs.anyDialogOpen)) {
      closeDetailDrawer();
    }
  }, [closeDetailDrawer, closeSessions, dialogs.anyDialogOpen, inspectorOverlay, sidebarOverlay]);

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
      // Two modal sheets cannot stack. A docked sidebar is never touched.
      if (sidebarOverlay) setSessionsOpen(false);
      if (inspectorOverlay) setDetailMaximized(false);
      setDetailTab(tab);
      setDetailOpen(true);
    },
    [inspectorOverlay, setDetailMaximized, setDetailOpen, setSessionsOpen, sidebarOverlay],
  );

  const openSessionsDrawer = useCallback((): void => {
    if (sidebarOverlay) setDetailOpen(false);
    setDetailMaximized(false);
    setSessionsOpen(true);
  }, [setDetailMaximized, setDetailOpen, setSessionsOpen, sidebarOverlay]);

  const openSettingsSection = useCallback(
    (section: SettingsSectionId = DEFAULT_SETTINGS_SECTION_ID): void => {
      dismissDrawers();
      dialogs.setSettingsDialog({ open: true, tab: section });
    },
    [dialogs.setSettingsDialog, dismissDrawers],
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

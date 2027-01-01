import type { ShellLayout } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useGroupRef } from 'react-resizable-panels';
import {
  layoutWithReset,
  resolveGroupLayout,
  stepDetailLayout,
  stepSessionsLayout,
} from './shell-layout-math.ts';

export { resolveGroupLayout } from './shell-layout-math.ts';
export interface ShellLayoutControllerOptions {
  readonly sidebarOverlay: boolean;
  readonly inspectorOverlay: boolean;
  readonly layout: ShellLayout | null;
  readonly remember: (next: ShellLayout) => void;
}

/**
 * One side panel's visibility. The docked preference and the overlay are kept
 * apart, so shrinking the window never overwrites what the user chose while docked.
 */
function useSidePanelOpen(overlay: boolean, dockedInitially: boolean) {
  const [dockedOpen, setDockedOpen] = useState(dockedInitially);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [wasOverlay, setWasOverlay] = useState(overlay);
  if (wasOverlay !== overlay) {
    setWasOverlay(overlay);
    // Widening with a sheet open keeps that panel on screen, now as a column.
    if (!overlay && overlayOpen) {
      setDockedOpen(true);
      setOverlayOpen(false);
    }
  }
  return [overlay ? overlayOpen : dockedOpen, overlay ? setOverlayOpen : setDockedOpen] as const;
}

/**
 * Desktop panel split state/persistence plus overlay drawer visibility. Drawer
 * dismissal rules and dialog coordination live in `useShellChrome` so there is
 * one owner for the modal-overlay constraints. Mutations stay out of the DOM
 * template so `WorkspaceShellTemplate` remains a pure slot composition.
 */
export function useShellLayout({
  sidebarOverlay,
  inspectorOverlay,
  layout,
  remember,
}: ShellLayoutControllerOptions) {
  const [sessionsOpen, setSessionsOpen] = useSidePanelOpen(sidebarOverlay, true);
  const [detailOpen, setDetailOpen] = useSidePanelOpen(inspectorOverlay, false);
  const [detailMaximized, setDetailMaximized] = useState(false);

  const groupRef = useGroupRef();
  // Only docked panels are columns of the split group; overlays are sheets.
  const sessionsDocked = !sidebarOverlay && sessionsOpen;
  const detailDocked = !inspectorOverlay && detailOpen;
  const groupSig = `${sessionsDocked ? 's' : ''}-${detailDocked ? 'd' : ''}`;
  const prevGroupSigRef = useRef<string | null>(null);

  // Keep `<Group id="dirijen-shell">` stably mounted across panel/width toggles so
  // switching between normal and wide inspector tabs never remounts the main pane or
  // orphans a previous ResizeObserver tree inside `react-resizable-panels`.
  useEffect(() => {
    if (sidebarOverlay || (detailDocked && detailMaximized)) return;
    if (prevGroupSigRef.current === null) {
      prevGroupSigRef.current = groupSig;
      return;
    }
    if (prevGroupSigRef.current === groupSig) return;
    prevGroupSigRef.current = groupSig;
    try {
      groupRef.current?.setLayout(resolveGroupLayout(layout, sessionsDocked, detailDocked));
    } catch {
      // Panels settle on next commit if layout update races mount.
    }
  }, [detailDocked, detailMaximized, groupRef, groupSig, layout, sessionsDocked, sidebarOverlay]);

  const rememberLayout = useCallback(
    (next: Record<string, number>) => {
      remember({ ...(layout ?? {}), ...next });
    },
    [layout, remember],
  );

  const onLayoutChanged = useCallback(
    (next: ShellLayout) => {
      rememberLayout(next);
    },
    [rememberLayout],
  );

  const onResetSessions = useCallback(() => {
    const next = resolveGroupLayout(layoutWithReset(layout, 'sessions'), sessionsDocked, detailDocked);
    groupRef.current?.setLayout(next);
    rememberLayout(next);
  }, [detailDocked, groupRef, layout, rememberLayout, sessionsDocked]);

  const onKeyboardSessionsStep = useCallback(
    (deltaPct: number) => {
      const api = groupRef.current;
      if (!api) return false;
      const updated = stepSessionsLayout(api.getLayout(), deltaPct);
      api.setLayout(updated);
      rememberLayout(updated);
      return true;
    },
    [groupRef, rememberLayout],
  );

  const onResetDetail = useCallback(() => {
    const next = resolveGroupLayout(layoutWithReset(layout, 'detail'), sessionsDocked, detailDocked);
    groupRef.current?.setLayout(next);
    rememberLayout(next);
  }, [detailDocked, groupRef, layout, rememberLayout, sessionsDocked]);

  const onKeyboardDetailStep = useCallback(
    (deltaPct: number) => {
      const api = groupRef.current;
      if (!api) return false;
      const updated = stepDetailLayout(api.getLayout(), deltaPct);
      api.setLayout(updated);
      rememberLayout(updated);
      return true;
    },
    [groupRef, rememberLayout],
  );

  return {
    sessionsOpen,
    setSessionsOpen,
    detailOpen,
    setDetailOpen,
    detailMaximized,
    setDetailMaximized,
    groupRef,
    defaultLayout: resolveGroupLayout(layout, sessionsDocked, detailDocked),
    onLayoutChanged,
    onResetSessions,
    onKeyboardSessionsStep,
    onResetDetail,
    onKeyboardDetailStep,
  };
}

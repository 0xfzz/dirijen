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
  readonly compact: boolean;
  readonly layout: ShellLayout | null;
  readonly remember: (next: ShellLayout) => void;
  readonly dialogsOpen?: boolean;
}

/**
 * Shell layout state: desktop panel split persistence, resize clamps, keyboard
 * resize steps, and compact drawer visibility. Mutations stay out of the DOM
 * template so `WorkspaceShellTemplate` remains a pure slot composition.
 */
export function useShellLayout({
  compact,
  layout,
  remember,
  dialogsOpen = false,
}: ShellLayoutControllerOptions) {
  const [sessionsOpen, setSessionsOpen] = useState(!compact);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailMaximized, setDetailMaximized] = useState(false);

  // Crossing wide -> compact closes both drawers so nothing stays trapped open.
  // Keyed on the transition rather than `compact` itself, so opening a drawer
  // while already compact is never immediately undone.
  const prevCompactRef = useRef(compact);
  useEffect(() => {
    if (compact && !prevCompactRef.current) {
      setSessionsOpen(false);
      setDetailOpen(false);
      setDetailMaximized(false);
    }
    prevCompactRef.current = compact;
  }, [compact]);

  // Compact: drawers are modal sheets, so opening any dialog must dismiss both
  // first — otherwise two top-layer overlays trap each other's pointer events.
  useEffect(() => {
    if (!compact || !dialogsOpen) return;
    setSessionsOpen(false);
    setDetailOpen(false);
    setDetailMaximized(false);
  }, [compact, dialogsOpen]);

  const groupRef = useGroupRef();
  const groupSig = `${sessionsOpen ? 's' : ''}-${detailOpen ? 'd' : ''}`;
  const prevGroupSigRef = useRef<string | null>(null);

  // Keep `<Group id="dirijen-shell">` stably mounted across panel/width toggles so
  // switching between normal and wide inspector tabs never remounts the main pane or
  // orphans a previous ResizeObserver tree inside `react-resizable-panels`.
  useEffect(() => {
    if (compact || (detailOpen && detailMaximized)) return;
    if (prevGroupSigRef.current === null) {
      prevGroupSigRef.current = groupSig;
      return;
    }
    if (prevGroupSigRef.current === groupSig) return;
    prevGroupSigRef.current = groupSig;
    try {
      groupRef.current?.setLayout(resolveGroupLayout(layout, sessionsOpen, detailOpen));
    } catch {
      // Panels settle on next commit if layout update races mount.
    }
  }, [compact, detailMaximized, detailOpen, groupRef, groupSig, layout, sessionsOpen]);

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
    const next = resolveGroupLayout(layoutWithReset(layout, 'sessions'), sessionsOpen, detailOpen);
    groupRef.current?.setLayout(next);
    rememberLayout(next);
  }, [detailOpen, groupRef, layout, rememberLayout, sessionsOpen]);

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
    const next = resolveGroupLayout(layoutWithReset(layout, 'detail'), sessionsOpen, detailOpen);
    groupRef.current?.setLayout(next);
    rememberLayout(next);
  }, [detailOpen, groupRef, layout, rememberLayout, sessionsOpen]);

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
    defaultLayout: resolveGroupLayout(layout, sessionsOpen, detailOpen),
    onLayoutChanged,
    onResetSessions,
    onKeyboardSessionsStep,
    onResetDetail,
    onKeyboardDetailStep,
  };
}

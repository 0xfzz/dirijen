import type { ShellLayout } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useGroupRef } from 'react-resizable-panels';
import { DEFAULT_SIZES, PANEL_IDS } from '../templates/workspace-shell-template.tsx';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Resolve persisted split fractions into a full requested layout for the current visible panels. */
export function resolveGroupLayout(
  saved: ShellLayout | null,
  showSessions: boolean,
  showDetail: boolean,
): ShellLayout {
  const s = showSessions ? clamp(saved?.[PANEL_IDS.sessions] ?? DEFAULT_SIZES.sessions, 14, 34) : 0;
  const d = showDetail ? clamp(saved?.[PANEL_IDS.detail] ?? DEFAULT_SIZES.detail, 20, 72) : 0;
  const m = Math.max(20, 100 - s - d);
  const out: Record<string, number> = { [PANEL_IDS.main]: m };
  if (showSessions) out[PANEL_IDS.sessions] = s;
  if (showDetail) out[PANEL_IDS.detail] = d;
  return out;
}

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
    const next = resolveGroupLayout(
      { ...(layout ?? {}), [PANEL_IDS.sessions]: DEFAULT_SIZES.sessions },
      sessionsOpen,
      detailOpen,
    );
    groupRef.current?.setLayout(next);
    rememberLayout(next);
  }, [detailOpen, groupRef, layout, rememberLayout, sessionsOpen]);

  const onKeyboardSessionsStep = useCallback(
    (deltaPct: number) => {
      const api = groupRef.current;
      if (!api) return false;
      const cur = api.getLayout();
      const s = cur[PANEL_IDS.sessions] ?? DEFAULT_SIZES.sessions;
      const m = cur[PANEL_IDS.main] ?? 50;
      const maxS = Math.min(34, s + m - 20);
      const nextS = clamp(s + deltaPct, 14, Math.max(14, maxS));
      const nextM = m - (nextS - s);
      const updated = { ...cur, [PANEL_IDS.sessions]: nextS, [PANEL_IDS.main]: nextM };
      api.setLayout(updated);
      rememberLayout(updated);
      return true;
    },
    [groupRef, rememberLayout],
  );

  const onResetDetail = useCallback(() => {
    const next = resolveGroupLayout(
      { ...(layout ?? {}), [PANEL_IDS.detail]: DEFAULT_SIZES.detail },
      sessionsOpen,
      detailOpen,
    );
    groupRef.current?.setLayout(next);
    rememberLayout(next);
  }, [detailOpen, groupRef, layout, rememberLayout, sessionsOpen]);

  const onKeyboardDetailStep = useCallback(
    (deltaPct: number) => {
      const api = groupRef.current;
      if (!api) return false;
      const cur = api.getLayout();
      const d = cur[PANEL_IDS.detail] ?? DEFAULT_SIZES.detail;
      const m = cur[PANEL_IDS.main] ?? 50;
      const maxD = Math.min(72, d + m - 20);
      const nextD = clamp(d - deltaPct, 20, Math.max(20, maxD));
      const nextM = m - (nextD - d);
      const updated = { ...cur, [PANEL_IDS.detail]: nextD, [PANEL_IDS.main]: nextM };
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

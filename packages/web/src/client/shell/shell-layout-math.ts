/**
 * Pure desktop shell split-layout math for `shell/use-shell-layout.ts`.
 *
 * Persisted fractions are clamped per panel; the main panel gets the remainder
 * with a 20% floor. Keyboard steps also clamp against the space the main panel
 * can donate, keeping the sum invariant. Bounds come from the shared client
 * runtime config so the shell template's pointer-resize limits cannot drift.
 */
import { clamp } from '@dirijen/web-sdk';
import {
  SHELL_LAYOUT_BOUNDS,
  SHELL_LAYOUT_DEFAULT_SIZES,
  SHELL_LAYOUT_MIN_SIZES_PX,
  SHELL_LAYOUT_PANEL_IDS,
  type ShellLayout,
} from '@dirijen/web-sdk/client';

export const PANEL_IDS = SHELL_LAYOUT_PANEL_IDS;
export const DEFAULT_SIZES = SHELL_LAYOUT_DEFAULT_SIZES;

export const SESSIONS_MIN = SHELL_LAYOUT_BOUNDS.sessions.min;
export const SESSIONS_MAX = SHELL_LAYOUT_BOUNDS.sessions.max;
export const DETAIL_MIN = SHELL_LAYOUT_BOUNDS.detail.min;
export const DETAIL_MAX = SHELL_LAYOUT_BOUNDS.detail.max;
export const MAIN_MIN = SHELL_LAYOUT_BOUNDS.main.min;
export const SHELL_MIN_SIZES_PX = SHELL_LAYOUT_MIN_SIZES_PX;

/** Resolve persisted split fractions into a full requested layout for the current visible panels. */
export function resolveGroupLayout(
  saved: ShellLayout | null,
  showSessions: boolean,
  showDetail: boolean,
): ShellLayout {
  const s = showSessions
    ? clamp(saved?.[PANEL_IDS.sessions] ?? DEFAULT_SIZES.sessions, SESSIONS_MIN, SESSIONS_MAX)
    : 0;
  const d = showDetail ? clamp(saved?.[PANEL_IDS.detail] ?? DEFAULT_SIZES.detail, DETAIL_MIN, DETAIL_MAX) : 0;
  const m = Math.max(MAIN_MIN, 100 - s - d);
  const out: Record<string, number> = { [PANEL_IDS.main]: m };
  if (showSessions) out[PANEL_IDS.sessions] = s;
  if (showDetail) out[PANEL_IDS.detail] = d;
  return out;
}

/** Apply one keyboard step to the sessions panel, preserving the main remainder. */
export function stepSessionsLayout(cur: ShellLayout, deltaPct: number): ShellLayout {
  const s = cur[PANEL_IDS.sessions] ?? DEFAULT_SIZES.sessions;
  const m = cur[PANEL_IDS.main] ?? 50;
  const maxS = Math.min(SESSIONS_MAX, s + m - MAIN_MIN);
  const nextS = clamp(s + deltaPct, SESSIONS_MIN, Math.max(SESSIONS_MIN, maxS));
  const nextM = m - (nextS - s);
  return { ...cur, [PANEL_IDS.sessions]: nextS, [PANEL_IDS.main]: nextM };
}

/** Apply one keyboard step to the detail panel, preserving the main remainder. */
export function stepDetailLayout(cur: ShellLayout, deltaPct: number): ShellLayout {
  const d = cur[PANEL_IDS.detail] ?? DEFAULT_SIZES.detail;
  const m = cur[PANEL_IDS.main] ?? 50;
  const maxD = Math.min(DETAIL_MAX, d + m - MAIN_MIN);
  const nextD = clamp(d - deltaPct, DETAIL_MIN, Math.max(DETAIL_MIN, maxD));
  const nextM = m - (nextD - d);
  return { ...cur, [PANEL_IDS.detail]: nextD, [PANEL_IDS.main]: nextM };
}

/** Saved fractions with one panel reset to its default while keeping the other. */
export function layoutWithReset(saved: ShellLayout | null, panel: 'sessions' | 'detail'): ShellLayout {
  return {
    ...(saved ?? {}),
    [PANEL_IDS[panel]]: DEFAULT_SIZES[panel],
  };
}

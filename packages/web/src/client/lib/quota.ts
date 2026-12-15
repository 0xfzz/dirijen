/**
 * Quota usage for the composer's session-details (gear) panel.
 *
 * Deliberately separate from the context window (`context-usage.ts`): the
 * context window is how many tokens are currently in context, while these are
 * the provider's allowance windows — a short rolling window, a weekly cap, a
 * monthly allowance — each with a percent used and a refresh time. This is
 * the harness's own "Models & Usage" panel, unified.
 *
 * Identity and merge mirror core exactly (`Session.quota`): windows are keyed
 * by `limitType|windowSeconds`, and a partial report merges defined fields
 * only, so the panel and `/api/sessions` can never disagree.
 */
import type { QuotaWindow } from '@dirijen/web-sdk';
import { type ContextLevel, clampPercent, contextLevel } from './context-usage.ts';

export type { QuotaWindow };

/** Which rolling window a reading belongs to — the same key core uses. */
export function quotaWindowKey(window: QuotaWindow): string {
  return `${window.limitType ?? ''}|${window.windowSeconds ?? ''}`;
}

const definedFields = (window: QuotaWindow): Partial<QuotaWindow> => {
  const reported: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(window)) {
    if (value !== undefined) reported[field] = value;
  }
  return reported as Partial<QuotaWindow>;
};

/**
 * Fold one `quota` report into the per-window readings.
 *
 * Returns a NEW array, or `null` when the report carries no defined field at
 * all (nothing changed, mirroring `patchUsage`).
 */
export function applyQuotaEvent(
  windows: readonly QuotaWindow[] | null | undefined,
  incoming: QuotaWindow,
): QuotaWindow[] | null {
  const reported = definedFields(incoming);
  if (Object.keys(reported).length === 0) return null;
  const next = [...(windows ?? [])];
  const key = quotaWindowKey(incoming);
  const index = next.findIndex((window) => quotaWindowKey(window) === key);
  const existing = index >= 0 ? next[index] : undefined;
  const merged = { ...existing, ...reported } as QuotaWindow;
  // Core keeps a window's earlier status when a partial report omits it;
  // mirror that here so the panel and `/api/sessions` cannot disagree.
  merged.status = reported.status ?? existing?.status ?? 'allowed';
  if (index >= 0) next[index] = merged;
  else next.push(merged);
  return next;
}

/**
 * Fold a whole reading into per-window readings, as core's session fold does.
 *
 * A live no-turn read bypasses that fold, so the panel applies it here: a
 * provider answering twice for one window shows one row, merged, not two.
 */
export function mergeQuotaWindows(windows: readonly QuotaWindow[]): QuotaWindow[] {
  let merged: QuotaWindow[] | undefined;
  for (const window of windows) merged = applyQuotaEvent(merged, window) ?? merged;
  return merged ?? [];
}

/** "5-hour", "7-day", "30-day", falling back to "90-minute" / "45-second". */
export function formatWindowDuration(windowSeconds: number): string {
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) return '';
  const day = 86_400;
  const hour = 3_600;
  const minute = 60;
  if (windowSeconds % day === 0) return `${windowSeconds / day}-day`;
  if (windowSeconds % hour === 0) return `${windowSeconds / hour}-hour`;
  if (windowSeconds % minute === 0) return `${windowSeconds / minute}-minute`;
  return `${Math.round(windowSeconds)}-second`;
}

const TIME_UNITS = new Set(['second', 'seconds', 'minute', 'minutes', 'hour', 'hours', 'day', 'days']);

/**
 * Display label for one window.
 *
 * The provider's own label wins when it says something real — humanized from
 * `five_hour` to "Five-hour", kept whole for group labels like "Gemini Models
 * weekly". A bare slot fallback ("primary") says nothing, so the duration
 * labels it instead: "30-day window".
 */
export function quotaLabel(window: QuotaWindow): string {
  const named = window.limitType?.trim();
  if (named !== undefined && named !== '' && named !== 'primary' && named !== 'secondary') {
    const tokens = named.split(/[\s_-]+/).filter(Boolean);
    const [first = '', second, ...rest] = tokens;
    // "five_hour" -> "Five-hour"; "seven_day_opus" -> "Seven-day opus";
    // anything else keeps its words whole: "Gemini Models weekly".
    const joined =
      second !== undefined && TIME_UNITS.has(second)
        ? [`${first}-${second}`, ...rest].join(' ')
        : tokens.join(' ');
    return joined.charAt(0).toUpperCase() + joined.slice(1);
  }
  if (window.windowSeconds !== undefined) {
    const duration = formatWindowDuration(window.windowSeconds);
    if (duration !== '') return `${duration} window`;
  }
  return 'Quota';
}

/** "82%", or "82.5%" when the provider reported a fraction of a percent. */
export function formatUsedPercent(usedPercent: number): string {
  const value = clampPercent(usedPercent);
  return `${Number.isInteger(value) ? String(value) : value.toFixed(1)}%`;
}

/** "Resets in 4d 13h 15m", "Resets in 2h 5m", "Resets in 40m" — or '' when unknown. */
export function formatQuotaReset(resetsAt: number | undefined, now: number = Date.now()): string {
  if (resetsAt === undefined || !Number.isFinite(resetsAt)) return '';
  const diffMs = resetsAt - now;
  if (diffMs <= 0) return 'Reset due';
  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const parts =
    days > 0
      ? `${days}d ${hours}h ${minutes}m`
      : hours > 0
        ? `${hours}h ${minutes}m`
        : minutes > 0
          ? `${minutes}m`
          : `${seconds}s`;
  return `Resets in ${parts}`;
}

/** The window does not currently apply; it carries no measurement (see the contract). */
export function quotaDisabled(window: QuotaWindow): boolean {
  return window.disabled === true;
}

/**
 * The short rolling window (the five-hour session limit and kin): the one
 * that fills and resets within a working session, so the panel gives it the
 * primary gauge and treats day-plus windows as secondary rails. Six hours
 * is the band's top end; durations are the provider's own.
 */
export function isShortQuotaWindow(window: QuotaWindow): boolean {
  return window.windowSeconds !== undefined && window.windowSeconds > 0 && window.windowSeconds <= 6 * 3_600;
}

/** Tightness for coloring: the worse of the percent level and the reported status. */
export function quotaLevel(window: QuotaWindow): ContextLevel {
  if (quotaDisabled(window)) return 'normal';
  const byPercent = window.usedPercent === undefined ? 'normal' : contextLevel(window.usedPercent);
  const byStatus: ContextLevel =
    window.status === 'rejected' ? 'critical' : window.status === 'warning' ? 'warning' : 'normal';
  if (byPercent === 'critical' || byStatus === 'critical') return 'critical';
  if (byPercent === 'warning' || byStatus === 'warning') return 'warning';
  return 'normal';
}

/**
 * Shortest window first (5-hour before weekly before monthly); unknown
 * durations last. A window that does not currently apply sorts after the
 * live windows of the same duration — the governing limit leads, the
 * dormant one follows it within its own band.
 */
export function sortedQuota(windows: readonly QuotaWindow[]): QuotaWindow[] {
  return [...windows].sort((a, b) => {
    const aSeconds = a.windowSeconds ?? Number.POSITIVE_INFINITY;
    const bSeconds = b.windowSeconds ?? Number.POSITIVE_INFINITY;
    if (aSeconds !== bSeconds) return aSeconds - bSeconds;
    const aDisabled = quotaDisabled(a) ? 1 : 0;
    const bDisabled = quotaDisabled(b) ? 1 : 0;
    if (aDisabled !== bDisabled) return aDisabled - bDisabled;
    return (b.usedPercent ?? -1) - (a.usedPercent ?? -1);
  });
}

/** Bar fill class for a tightness level. */
export function quotaFillClass(level: ContextLevel): string {
  return level === 'critical' ? 'bg-destructive' : level === 'warning' ? 'bg-warning' : 'bg-foreground/60';
}

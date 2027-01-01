import type { QuotaWindow } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  formatQuotaReset,
  formatUsedPercent,
  isShortQuotaWindow,
  mergeQuotaWindows,
  quotaDisabled,
  quotaFillClass,
  quotaLabel,
  quotaLevel,
  quotaWindowKey,
  sortedQuota,
} from '../../lib/quota.ts';

export const QuotaUsage = defineSurface('session.quota', QuotaUsageView);

/**
 * The quota rows: one bar per allowance window (percent USED, reset
 * countdown) — the unified shape of each harness's own usage panel.
 *
 * Hierarchy follows how the limits bite: the short rolling window (the
 * five-hour limit) carries the primary gauge, because it is the one that
 * fills and resets mid-session; day-plus windows sit beneath it as quieter
 * secondary rails. A window that does not currently apply renders as one
 * muted line naming that fact — never a bar, because its fraction is not a
 * measurement — so "not in effect" reads differently from "never reported".
 *
 * These are LIMITS — plan quota — never the context window.
 */
function QuotaUsageView({
  quota,
  emptyNote = 'No quota windows reported.',
}: {
  quota?: readonly QuotaWindow[] | null;
  emptyNote?: string;
}) {
  const windows = sortedQuota(mergeQuotaWindows(quota ?? []));
  if (windows.length === 0) {
    return (
      <p data-ui="quota-empty" className="type-caption text-muted-foreground">
        {emptyNote}
      </p>
    );
  }
  return (
    <div className="space-y-1.5">
      {windows.map((window) => (
        <QuotaRow key={quotaWindowKey(window)} window={window} />
      ))}
    </div>
  );
}

function QuotaRow({ window }: { window: QuotaWindow }) {
  const label = quotaLabel(window);

  if (quotaDisabled(window)) {
    return (
      <div data-ui="quota-row" data-quota-disabled="true" className="flex items-baseline gap-2 text-ui-xs">
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>
        <span className="shrink-0 text-muted-foreground">Does not apply now</span>
      </div>
    );
  }

  const short = isShortQuotaWindow(window);
  const exhausted =
    window.status === 'rejected' || (window.usedPercent !== undefined && window.usedPercent >= 100);
  const reset = formatQuotaReset(window.resetsAt);
  const trailing =
    window.usedPercent === undefined ? window.status : `${formatUsedPercent(window.usedPercent)} used`;

  return (
    <div data-ui="quota-row" className="space-y-1">
      <div
        className={cn(
          'flex items-center justify-between gap-2 text-ui-xs',
          short ? 'font-medium text-foreground' : 'text-muted-foreground',
        )}
      >
        <span className="min-w-0 truncate">{label}</span>
        <span className="shrink-0 tabular-nums">{trailing}</span>
      </div>
      {window.usedPercent === undefined &&
      reset === '' &&
      !exhausted &&
      window.status !== 'warning' ? null : (
        <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
          {window.usedPercent === undefined ? null : (
            <div
              className={cn('min-w-10 flex-1 overflow-hidden rounded-full bg-muted', short ? 'h-1.5' : 'h-1')}
              aria-hidden="true"
            >
              <div
                className={cn(
                  'h-full w-(--quota-w) rounded-full transition-[width] duration-300',
                  quotaFillClass(quotaLevel(window)),
                )}
                style={
                  { '--quota-w': `${Math.min(100, Math.max(0, window.usedPercent))}%` } as React.CSSProperties
                }
              />
            </div>
          )}
          {reset === '' ? null : (
            <span
              className="shrink-0"
              title={window.resetsAt === undefined ? undefined : new Date(window.resetsAt).toLocaleString()}
            >
              {reset}
            </span>
          )}
          {exhausted ? (
            <span className="shrink-0 text-destructive">Limit reached</span>
          ) : window.status === 'warning' ? (
            <span className="shrink-0 text-warning">Near limit</span>
          ) : null}
        </div>
      )}
    </div>
  );
}

import type { AdapterInfo, Message, Session, Usage } from '@dirijen/web-sdk';
import { Popover, PopoverContent, PopoverTrigger } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type ReactNode, useState } from 'react';
import { compactionInFlight, contextDisplay, liveContext } from '../../lib/context-usage.ts';
import { type SessionDetailsClient, SessionDetailsSections } from './session-details-sections.tsx';
import { useQuotaSnapshot } from './use-quota-snapshot.ts';

/**
 * Quiet percentage / token indicator in the composer toolbar with the full
 * breakdown inside a click popover so metrics stay 1 click away without
 * crowding the toolbar.
 *
 * The meter itself is the CONTEXT WINDOW only (tokens currently in context
 * against the model's window size). On compact surfaces the session-details
 * sections (approval mode, quota usage, MCP servers) are hosted in the same
 * popover below the context/status block, while desktop keeps the dedicated
 * gear popover.
 */
export function ContextMeter({
  usage,
  messages,
  busy,
  compact = false,
  hasIssue = false,
  status,
  details,
}: {
  usage?: Usage | null;
  messages: readonly Message[];
  busy: boolean;
  compact?: boolean | undefined;
  /** An MCP server needs attention; surface it without opening the popover. */
  hasIssue?: boolean | undefined;
  /** Quiet secondary status hosted inside the same popover, never on the toolbar. */
  status?: ReactNode | undefined;
  /** Session details hosted here below the compact breakpoint, hidden at >=480px. */
  details?:
    | {
        readonly client: SessionDetailsClient;
        readonly session: Session;
        readonly adapter: AdapterInfo | undefined;
      }
    | undefined;
}) {
  const [open, setOpen] = useState(false);
  const quota = useQuotaSnapshot(details?.client, details?.session.adapterId, open && details !== undefined);
  const reading = liveContext(messages, busy, usage);
  const view = contextDisplay(reading);
  const hasCapacity = view.hasWindow;
  const hasReading = view.hasPercent || view.tokensLabel !== '—' || hasCapacity;
  // A compaction is invisible in the composer otherwise: the session is busy but
  // nothing is streaming, and the divider is wherever the transcript ends.
  const compacting = compactionInFlight(messages);
  if (!hasReading && !compacting && status === undefined && !hasIssue && details === undefined) {
    return null;
  }

  const tone =
    view.level === 'critical'
      ? 'text-destructive'
      : view.level === 'warning'
        ? 'text-warning'
        : 'text-subtle-foreground hover:text-foreground';
  const fill =
    view.level === 'critical'
      ? 'bg-destructive'
      : view.level === 'warning'
        ? 'bg-warning'
        : 'bg-foreground/60';

  const estimate = busy ? ' (includes streaming estimate)' : '';
  const readingTitle = hasReading
    ? view.hasPercent
      ? `Context ${view.percentLabel} full: ${view.tokensLabel} of ${view.maxLabel}${estimate}`
      : view.tokensLabel !== '—'
        ? `Context: ${view.tokensLabel} used${estimate}`
        : `Context window: ${view.maxLabel}`
    : 'Composer status';
  const summaryTitle = compacting ? `Compacting context · ${readingTitle}` : readingTitle;
  const accessibleTitle = hasIssue ? `${summaryTitle} · MCP servers need attention` : summaryTitle;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        variant="ghost"
        size="xs"
        shape="pill"
        title={accessibleTitle}
        aria-label={accessibleTitle}
        data-context-meter=""
        data-ui="composer-status-trigger"
        className={cn(
          'h-7 min-h-0 px-1.5 font-mono text-ui-xs font-normal tabular-nums touch-or-compact:h-9',
          hasReading ? tone : 'text-subtle-foreground hover:text-foreground',
        )}
      >
        <span>
          {compacting
            ? 'Compacting…'
            : hasReading
              ? view.hasPercent
                ? view.percentLabel
                : view.tokensLabel !== '—'
                  ? compact
                    ? view.tokensLabel
                    : view.compactLabel
                  : compact
                    ? view.maxLabel
                    : view.compactLabel
              : 'Status'}
        </span>
        {hasIssue ? (
          <span
            data-ui="composer-status-issue"
            className="ml-0.5 inline-block size-1.5 shrink-0 rounded-full bg-warning"
            aria-hidden="true"
          />
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        data-ui="composer-status-panel"
        className="w-[min(20rem,calc(100vw-16px))] space-y-2.5 p-3"
      >
        {compacting ? (
          <p data-ui="composer-compacting" className="text-ui-xs text-foreground">
            Compacting context — the harness is summarising this conversation.
          </p>
        ) : null}
        {hasReading ? (
          <>
            <div className="flex items-center justify-between gap-2 text-ui-xs font-medium text-foreground">
              <span>Context window</span>
              <span className="font-mono tabular-nums">
                {view.hasPercent ? view.percentLabel : hasCapacity ? view.maxLabel : view.tokensLabel}
              </span>
            </div>
            {view.hasPercent ? (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <div
                  className={cn('h-full rounded-full transition-[width] duration-300', fill)}
                  style={{ width: `${view.fillPercent}%` }}
                />
              </div>
            ) : null}
            <div className="flex items-center justify-between text-ui-xs text-muted-foreground">
              <span>Used</span>
              <span className="font-mono tabular-nums text-foreground">
                {view.hasPercent
                  ? `${view.tokensLabel} / ${view.maxLabel}`
                  : hasCapacity
                    ? `— / ${view.maxLabel}`
                    : view.tokensLabel}
              </span>
            </div>
            {!view.hasPercent && view.tokensLabel === '—' && hasCapacity ? (
              <p className="text-ui-2xs text-muted-foreground">
                No fresh token reading yet — usage is unknown, not zero, until the harness reports again after
                the next turn.
              </p>
            ) : busy ? (
              <p className="text-ui-2xs text-muted-foreground">Includes an estimate for the live reply.</p>
            ) : null}
          </>
        ) : (
          <p className="text-ui-xs text-muted-foreground">No context usage reported yet.</p>
        )}
        {status === undefined ? null : (
          <div data-ui="composer-status-secondary" className="space-y-2.5 border-t border-border/60 pt-2.5">
            {status}
          </div>
        )}
        {details === undefined ? null : (
          <div data-ui="composer-status-details" className="space-y-2.5 border-t border-border/60 pt-2.5">
            <SessionDetailsSections
              client={details.client}
              session={details.session}
              adapter={details.adapter}
              fetchedQuota={quota.quota}
              quotaLoading={quota.loading}
              quotaError={quota.error}
              onRetryQuota={quota.retry}
            />
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

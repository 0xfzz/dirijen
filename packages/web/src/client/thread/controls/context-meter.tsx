import type { AdapterInfo, Message, Session, Usage } from '@dirijen/web-sdk';
import { defineSurface, Popover, PopoverContent, PopoverTrigger, StatusDot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type ReactNode, useState } from 'react';
import { compactionInFlight, completeReading, contextDisplay, liveContext } from '../../lib/context-usage.ts';
import { type SessionDetailsClient, SessionDetailsSections } from './session-details-sections.tsx';
import { useQuotaSnapshot } from './use-quota-snapshot.ts';

export const ContextMeter = defineSurface('session.contextMeter', ContextMeterView);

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
function ContextMeterView({
  usage,
  messages,
  busy,
  compact = false,
  hasIssue = false,
  status,
  details,
  activeModel,
  windowInvalidated = false,
  transcriptLoaded = false,
}: {
  usage?: Usage | null;
  messages: readonly Message[];
  busy: boolean;
  /** The model currently in effect, so transcript usage from another model is ignored. */
  activeModel?: string | undefined;
  /** The live usage cleared its window on a model switch; never backfill it from history. */
  windowInvalidated?: boolean | undefined;
  compact?: boolean | undefined;
  /** `messages` is the whole transcript, so a missing count may be filled in from it. */
  transcriptLoaded?: boolean | undefined;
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
  const reading = completeReading(
    liveContext(messages, busy, usage, {
      ...(activeModel !== undefined ? { activeModel } : {}),
      ...(windowInvalidated ? { windowInvalidated: true } : {}),
    }),
    messages,
    transcriptLoaded,
  );
  const view = contextDisplay(reading);
  const hasCapacity = view.hasWindow;
  const hasReading = view.hasPercent || view.tokensLabel !== '—' || hasCapacity;
  // A compaction is invisible in the composer otherwise: the session is busy but
  // nothing is streaming, and the divider is wherever the transcript ends.
  const compacting = compactionInFlight(messages);
  if (!hasReading && !compacting && status === undefined && !hasIssue && !busy && details === undefined) {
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
          'h-7 min-h-0 px-1.5 tabular-nums touch-or-compact:h-9 coarse:min-w-11',
          'type-control-compact',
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
          <StatusDot data-ui="composer-status-issue" tone="warning" size="xs" className="ml-0.5" />
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        data-ui="composer-status-panel"
        className="w-80 popover-max-w-sm space-y-2.5 p-3"
      >
        {compacting ? (
          <p role="status" data-ui="composer-compacting" className="type-caption text-foreground">
            Compacting context — the harness is summarising this conversation.
          </p>
        ) : null}
        {hasReading ? (
          <>
            <div className="flex items-center justify-between gap-2 text-ui-xs font-medium text-foreground">
              <span>Context window</span>
              <span className="tabular-nums">
                {view.hasPercent ? view.percentLabel : hasCapacity ? view.maxLabel : view.tokensLabel}
              </span>
            </div>
            {view.hasPercent ? (
              <div
                role="progressbar"
                aria-label="Context window usage"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(view.fillPercent)}
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className={cn(
                    'h-full w-full origin-left scale-x-(--meter-scale) rounded-full transition-transform duration-300',
                    fill,
                  )}
                  style={
                    {
                      '--meter-scale': `${Math.max(0, Math.min(100, view.fillPercent)) / 100}`,
                    } as React.CSSProperties
                  }
                />
              </div>
            ) : null}
            <div className="flex items-center justify-between text-ui-xs text-muted-foreground">
              <span>Used</span>
              <span className="tabular-nums text-foreground">
                {view.hasPercent
                  ? `${view.tokensLabel} / ${view.maxLabel}`
                  : hasCapacity
                    ? `— / ${view.maxLabel}`
                    : view.tokensLabel}
              </span>
            </div>
            {!view.hasPercent && view.tokensLabel === '—' && hasCapacity ? (
              <p className="type-caption text-muted-foreground">
                No fresh token reading yet — usage is unknown, not zero, until the harness reports again after
                the next turn.
              </p>
            ) : busy ? (
              <p className="type-caption text-muted-foreground">Includes an estimate for the live reply.</p>
            ) : null}
          </>
        ) : (
          <p className="type-caption text-muted-foreground">No context usage reported yet.</p>
        )}
        {status === undefined ? null : (
          <div data-ui="composer-status-secondary" className="space-y-2.5 border-t border-border pt-2.5">
            {status}
          </div>
        )}
        {details === undefined ? null : (
          <div data-ui="composer-status-details" className="space-y-2.5 border-t border-border pt-2.5">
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

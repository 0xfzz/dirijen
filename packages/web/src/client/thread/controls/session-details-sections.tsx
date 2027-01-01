import type { AdapterInfo, QuotaWindow, Session } from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi } from '@dirijen/web-sdk/client';
import { Alert, AlertDescription, Button, defineSurface } from '@dirijen/web-sdk/ui';
import { mergeQuotaWindows } from '../../lib/quota.ts';
import { ModePickerBody } from './mode-control.tsx';
import { QuotaUsage } from './quota-usage.tsx';

export type SessionDetailsClient = Pick<SessionApi, 'setMode' | 'mcpServers'> &
  Pick<AdapterApi, 'adapterQuota'>;

export const SessionDetailsSections = defineSurface('session.details', SessionDetailsSectionsView);

/**
 * Shared session-detail body: approval mode, live quota usage, and MCP servers.
 * Hosted by the desktop gear popover and, below the compact container
 * breakpoint, inside the context/status popover so no info is lost on phones.
 */
function SessionDetailsSectionsView({
  client,
  session,
  adapter,
  fetchedQuota,
  quotaLoading,
  quotaError,
  onRetryQuota,
}: {
  readonly client: SessionDetailsClient;
  readonly session: Session;
  readonly adapter: AdapterInfo | undefined;
  readonly fetchedQuota: readonly QuotaWindow[] | undefined;
  readonly quotaLoading: boolean;
  readonly quotaError: string | null;
  readonly onRetryQuota: () => void;
}) {
  const reported = session.quota ?? [];
  const liveQuota = fetchedQuota !== undefined && fetchedQuota.length > 0 ? fetchedQuota : undefined;
  // A live reading refreshes the windows it carries; it does not erase the
  // ones it omits. Reported windows the snapshot lacks stay visible as the
  // last in-session reading instead of vanishing while still live.
  const shownQuota = liveQuota !== undefined ? mergeQuotaWindows([...reported, ...liveQuota]) : reported;
  const emptyQuotaNote = quotaLoading
    ? 'Loading quota usage…'
    : adapter?.quota?.reportable
      ? 'No quota windows reported right now.'
      : "This harness doesn't report quota usage.";

  return (
    <>
      <section data-ui="composer-details-mode" className="border-t border-border pt-2.5">
        {/* No `onApplied` close: values turn in place so the panel stays open. */}
        <ModePickerBody client={client} session={session} adapter={adapter} compact />
      </section>

      <section data-ui="composer-details-quota" className="space-y-1.5 border-t border-border pt-2.5">
        <h4 className="text-ui-xs font-medium text-foreground">Quota usage</h4>
        {quotaError !== null ? (
          <Alert
            variant="destructive"
            size="compact"
            action={
              <Button type="button" variant="outline" size="xs" onClick={onRetryQuota}>
                Retry
              </Button>
            }
          >
            <AlertDescription className="text-ui-xs break-words text-destructive">
              {quotaError}
            </AlertDescription>
          </Alert>
        ) : null}
        {shownQuota.length > 0 ? (
          <>
            <QuotaUsage quota={shownQuota} emptyNote={emptyQuotaNote} />
            {liveQuota === undefined ? (
              <p className="type-caption text-muted-foreground">Last reported in this session.</p>
            ) : null}
          </>
        ) : (
          <QuotaUsage emptyNote={emptyQuotaNote} />
        )}
      </section>

      <section data-ui="composer-details-mcp" className="border-t border-border pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui-xs font-medium text-foreground">MCP servers</span>
          <span className="text-ui-xs text-muted-foreground">View in Session inspector</span>
        </div>
      </section>
    </>
  );
}

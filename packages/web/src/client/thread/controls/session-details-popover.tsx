import type { QuotaWindow } from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi } from '@dirijen/web-sdk/client';
import { Overridable, Popover, PopoverContent, PopoverTrigger } from '@dirijen/web-sdk/ui';
import { GearSix } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import { mergeQuotaWindows } from '../../lib/quota.ts';
import type { ControlProps } from './control-props.ts';
import { McpServersList } from './mcp-servers-list.tsx';
import { ModePickerBody } from './mode-control.tsx';
import { QuotaUsage } from './quota-usage.tsx';

export type SessionDetailsClient = Pick<SessionApi, 'setMode' | 'mcpServers'> &
  Pick<AdapterApi, 'adapterQuota'>;

/**
 * The composer's gear: the session's DETAIL panel — information about this
 * session, not the controls for the next message. What the session is
 * running under (approval mode), what allowance is left (quota usage), and
 * what is plugged into it (MCP servers), in that order: safety state first,
 * then the send-blocking number, then the inventory. Summary-first layout:
 * each section leads with its current value (the mode's name beside its
 * label, the quota windows with the shortest first, the MCP count), and
 * turning a value happens in place — mode choices are chips, not a tall
 * list; MCP rows fold behind their count and open unasked only when a
 * server needs attention. The whole panel fits a glance instead of
 * scrolling; nothing is removed, only folded.
 *
 * The model picker deliberately does NOT live here: choosing the model for
 * the next message is the most frequent per-turn decision, so it sits in the
 * toolbar itself as the `ModelChip` pill, the way every other composer's
 * model selector does. This panel answers "what is this session?", the pill
 * answers "what runs next?".
 *
 * Opening it fetches quota live from the harness, so quota is visible
 * without sending a prompt; windows the session already reported during a
 * turn are the fallback for harnesses that cannot answer directly.
 */
export function SessionDetailsPopover({
  client,
  session,
  adapter,
  hasIssue = false,
}: ControlProps<SessionDetailsClient> & { hasIssue?: boolean | undefined }) {
  const [open, setOpen] = useState(false);
  const [fetchedQuota, setFetchedQuota] = useState<QuotaWindow[] | undefined>(undefined);
  const [quotaLoading, setQuotaLoading] = useState(false);

  // Quota is fetched when the panel opens — asking the harness directly, no
  // turn is sent. A harness that cannot answer falls back to what this
  // session already reported, labelled as such below.
  useEffect(() => {
    if (!open) return;
    let live = true;
    setFetchedQuota(undefined);
    setQuotaLoading(true);
    void client
      .adapterQuota(session.adapterId)
      .then((windows) => {
        if (live) setFetchedQuota(windows);
      })
      .catch(() => {
        if (live) setFetchedQuota(undefined);
      })
      .finally(() => {
        if (live) setQuotaLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, open, session.adapterId]);

  const reported = session.quota ?? [];
  const liveQuota = fetchedQuota !== undefined && fetchedQuota.length > 0 ? fetchedQuota : undefined;
  // A live reading refreshes the windows it carries; it does not erase the
  // ones it omits. Reported windows the snapshot lacks (a secondary window
  // the endpoint leaves null) stay visible as the last in-session reading
  // instead of vanishing from the panel while still live on the session.
  const shownQuota = liveQuota !== undefined ? mergeQuotaWindows([...reported, ...liveQuota]) : reported;
  const emptyQuotaNote = quotaLoading
    ? 'Loading quota usage…'
    : adapter?.quota?.reportable
      ? 'No quota windows reported right now.'
      : "This harness doesn't report quota usage.";

  return (
    <Overridable
      id="composer.sessionDetails"
      props={{ client, session, adapter, hasIssue }}
      fallback={() => (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            variant="ghost"
            size="icon-sm"
            shape="pill"
            data-ui="composer-details-trigger"
            aria-label="Session details: approval mode, MCP servers, quota usage"
            title="Session details — approval mode, MCP servers, quota"
            className="relative size-7 shrink-0 text-muted-foreground hover:text-foreground touch-or-compact:size-9"
          >
            <GearSix size={15} aria-hidden="true" />
            {hasIssue ? (
              <span
                data-ui="composer-details-issue"
                className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-warning"
                aria-hidden="true"
              />
            ) : null}
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="start"
            data-ui="composer-details-panel"
            className="max-h-[min(72dvh,36rem)] w-[min(21rem,calc(100vw-16px))] space-y-2.5 overflow-y-auto p-3"
          >
            <div className="flex items-center gap-2">
              <HarnessGlyph adapterId={session.adapterId} size={15} className="shrink-0" />
              <span className="text-ui-sm font-semibold text-foreground">Session details</span>
              <span className="min-w-0 flex-1 truncate text-right text-ui-2xs text-muted-foreground">
                {adapter?.name ?? session.adapterId}
              </span>
            </div>

            <section data-ui="composer-details-mode" className="border-t border-border/60 pt-2.5">
              {/* No `onApplied` close: values turn in place (see the header
                  note), so applying a mode keeps the panel — and the quota
                  and MCP readings beside it — open. */}
              <ModePickerBody client={client} session={session} adapter={adapter} compact />
            </section>

            <section
              data-ui="composer-details-quota"
              className="space-y-1.5 border-t border-border/60 pt-2.5"
            >
              <h4 className="text-ui-xs font-medium text-foreground">Quota usage</h4>
              {shownQuota.length > 0 ? (
                <>
                  <QuotaUsage quota={shownQuota} emptyNote={emptyQuotaNote} />
                  {liveQuota === undefined ? (
                    <p className="text-ui-2xs text-muted-foreground">Last reported in this session.</p>
                  ) : null}
                </>
              ) : (
                <QuotaUsage quota={undefined} emptyNote={emptyQuotaNote} />
              )}
            </section>

            <section data-ui="composer-details-mcp" className="border-t border-border/60 pt-2.5">
              <McpServersList client={client} session={session} adapter={adapter} variant="popover" />
            </section>
          </PopoverContent>
        </Popover>
      )}
    />
  );
}

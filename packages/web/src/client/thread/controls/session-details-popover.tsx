import { Overridable, Popover, PopoverContent, PopoverTrigger, StatusDot } from '@dirijen/web-sdk/ui';
import { GearSix } from '@phosphor-icons/react';
import { useState } from 'react';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import type { ControlProps } from './control-props.ts';
import { type SessionDetailsClient, SessionDetailsSections } from './session-details-sections.tsx';
import { useQuotaSnapshot } from './use-quota-snapshot.ts';

export type { SessionDetailsClient } from './session-details-sections.tsx';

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
 *
 * Below the compact container breakpoint (`@[480px]/thread`) the trigger hides
 * and `ContextMeter` hosts the same sections in its popover instead.
 */
export function SessionDetailsPopover({
  client,
  session,
  adapter,
  hasIssue = false,
}: ControlProps<SessionDetailsClient> & { hasIssue?: boolean | undefined }) {
  const [open, setOpen] = useState(false);
  const quota = useQuotaSnapshot(client, session.adapterId, open);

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
            aria-label={
              hasIssue
                ? 'Session details: approval mode, MCP servers need attention, quota usage'
                : 'Session details: approval mode, MCP servers, quota usage'
            }
            title="Session details — approval mode, MCP servers, quota"
            className="relative hidden size-7 shrink-0 text-muted-foreground hover:text-foreground touch-or-compact:size-9 @[480px]/thread:inline-flex"
          >
            <GearSix size={15} aria-hidden="true" />
            {hasIssue ? (
              <StatusDot
                data-ui="composer-details-issue"
                tone="warning"
                size="xs"
                className="absolute top-0.5 right-0.5"
              />
            ) : null}
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="start"
            data-ui="composer-details-panel"
            className="w-[min(21rem,calc(100vw-16px))] space-y-2.5 p-3"
          >
            <div className="flex items-center gap-2">
              <HarnessGlyph adapterId={session.adapterId} size={15} className="shrink-0" />
              <span className="text-ui-sm font-semibold text-foreground">Session details</span>
              <span className="min-w-0 flex-1 truncate text-right text-ui-2xs text-muted-foreground">
                {adapter?.name ?? session.adapterId}
              </span>
            </div>
            <SessionDetailsSections
              client={client}
              session={session}
              adapter={adapter}
              fetchedQuota={quota.quota}
              quotaLoading={quota.loading}
              quotaError={quota.error}
              onRetryQuota={quota.retry}
            />
          </PopoverContent>
        </Popover>
      )}
    />
  );
}

import type { AdapterInfo, Message, QuotaWindow, Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { Button, defineSurface, useToast } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type CSSProperties, useEffect } from 'react';
import { useContextReading } from '../composer/toolbar/composer-context-meter.tsx';
import {
  formatQuotaReset,
  formatUsedPercent,
  formatWindowDuration,
  isShortQuotaWindow,
  quotaDisabled,
  quotaFillClass,
  quotaLevel,
} from '../lib/quota.ts';
import { sessionIsBusy } from '../sidebar/session-title.ts';
import { useAction } from '../thread/controls/action.ts';
import { availability, firstReason, idleAvailability } from '../thread/controls/capability.ts';
import { compactionNote } from '../thread/controls/compaction-note.ts';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { CHAT_DETAILS_SECTION, InspectorDisclosure } from './inspector-disclosure.tsx';

interface MemorySectionProps {
  readonly client: Pick<SessionApi, 'compact'>;
  readonly session: Session;
  readonly adapter: AdapterInfo | undefined;
  readonly messages: readonly Message[];
  /** Merged quota windows, shortest first. */
  readonly quota: readonly QuotaWindow[];
}

/** "resets in 1h 42m" from the shared "Resets in …" copy; '' when the reset is unknown. */
function resetClause(window: QuotaWindow): string {
  const reset = formatQuotaReset(window.resetsAt);
  return reset === '' ? '' : reset.charAt(0).toLowerCase() + reset.slice(1);
}

export const MemorySection = defineSurface('inspector.chatDetails.memory', MemorySectionView);

/**
 * "Memory & usage · N%" with the context window's share, the five-hour quota
 * bar, and the compact action. Each figure appears only when the harness
 * reported it: no percent without a window size, no bar without a quota
 * window, and the compact button is disabled with its reason when the harness
 * cannot compact or a turn is running.
 */
function MemorySectionView({ client, session, adapter, messages, quota }: MemorySectionProps) {
  const toast = useToast();
  const action = useAction();
  const { view } = useContextReading(session, messages, sessionIsBusy(session.state));
  const percent = view.hasPercent ? view.percentLabel : null;

  const shortWindow = quota.find(
    (window) => isShortQuotaWindow(window) && !quotaDisabled(window) && window.usedPercent !== undefined,
  );
  const compactReason = firstReason(availability(adapter, 'compact'), idleAvailability(session.state));

  useEffect(() => {
    if (action.note !== null) toast.push(action.note, action.noteVariant);
  }, [action.note, action.noteVariant, toast]);

  const tidy = (): void => {
    action.run(async () => compactionNote(await client.compact(session.id)));
  };

  const usedPercent = shortWindow?.usedPercent ?? 0;
  // The calm level is solid ink, as in the design; only a tight window takes the warning tone.
  const level = shortWindow === undefined ? 'normal' : quotaLevel(shortWindow);
  const fillClass = level === 'normal' ? 'bg-foreground' : quotaFillClass(level);
  const usageHead = shortWindow
    ? `${formatWindowDuration(shortWindow.windowSeconds ?? 0)} usage: ${formatUsedPercent(usedPercent)}`
    : '';
  const usageReset = shortWindow ? resetClause(shortWindow) : '';

  return (
    <section className={CHAT_DETAILS_SECTION} data-ui="chat-details-memory">
      <InspectorDisclosure title={percent === null ? 'Memory & usage' : `Memory & usage · ${percent}`}>
        {shortWindow === undefined ? null : (
          <div className="flex flex-col gap-2">
            <div
              role="progressbar"
              aria-label={`${formatWindowDuration(shortWindow.windowSeconds ?? 0)} usage`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(usedPercent)}
              className="h-1.25 overflow-hidden rounded-full bg-border/60"
            >
              <div
                className={cn('h-full w-(--quota-w) rounded-full transition-[width] duration-300', fillClass)}
                style={{ '--quota-w': `${Math.min(100, Math.max(0, usedPercent))}%` } as CSSProperties}
              />
            </div>
            <p className="type-caption text-muted-foreground">
              {usageReset === '' ? usageHead : `${usageHead} · ${usageReset}`}
            </p>
          </div>
        )}
        <div className="flex flex-col items-start gap-2">
          <Button
            type="button"
            variant="outline"
            size="compact"
            data-ui="chat-details-tidy-memory"
            disabled={compactReason !== null || action.pending}
            aria-busy={action.pending}
            onClick={tidy}
            className="px-3 font-medium"
          >
            {action.pending ? 'Tidying up…' : 'Tidy up memory'}
          </Button>
          {compactReason === null ? null : (
            <p className="type-caption text-muted-foreground">{compactReason}</p>
          )}
          <RefusalNotice refusal={action.refusal} />
        </div>
      </InspectorDisclosure>
    </section>
  );
}

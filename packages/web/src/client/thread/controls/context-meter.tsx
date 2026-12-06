import type { Message, Usage } from '@dirijen/web-sdk';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { contextDisplay, liveContext } from '../../lib/context-usage.ts';

/**
 * How full the harness's context window is, shown in the composer.
 *
 * Renders nothing until a harness has reported a reading: an empty meter would
 * imply a window we know nothing about. The reading comes from the session's live
 * usage telemetry (fed by every SSE usage event, including mid-turn ones), with
 * the transcript only as a fallback. While a turn streams, an estimate of the
 * reply is added only when the harness has not reported this turn already, so the
 * bar moves during a long answer without jumping at the end.
 */
export function ContextMeter({
  usage,
  messages,
  busy,
  compact = false,
}: {
  usage?: Usage | null;
  messages: readonly Message[];
  busy: boolean;
  compact?: boolean | undefined;
}) {
  const reading = liveContext(messages, busy, usage);
  if (reading === null) return null;

  const view = contextDisplay(reading);
  if (!view.hasPercent && view.tokensLabel === '—') return null;

  const tone =
    view.level === 'critical'
      ? 'text-destructive'
      : view.level === 'warning'
        ? 'text-warning'
        : 'text-subtle-foreground';
  const fill =
    view.level === 'critical'
      ? 'bg-destructive'
      : view.level === 'warning'
        ? 'bg-warning'
        : 'bg-muted-foreground/50';

  const estimate = busy ? ' (includes an estimate of the streaming reply)' : '';
  const title = view.hasPercent
    ? `Context ${view.percentLabel} full: ${view.tokensLabel} of ${view.maxLabel}${estimate}`
    : `Context: ${view.tokensLabel} used, window not reported by this harness${estimate}`;

  return (
    <span className="flex items-center gap-1.5" title={title} data-context-meter="">
      {view.hasPercent && !compact ? (
        <span
          className="hidden h-1 w-10 overflow-hidden rounded-full bg-border @[440px]/thread:block"
          aria-hidden="true"
        >
          <span
            className={cn('block h-full rounded-full transition-[width] duration-300', fill)}
            style={{ width: `${view.fillPercent}%` }}
          />
        </span>
      ) : null}
      <span className={cn('whitespace-nowrap font-mono text-ui-2xs', tone)}>
        {view.hasPercent ? (
          compact ? (
            view.percentLabel
          ) : (
            <>
              <span className="@[440px]/thread:hidden">{view.percentLabel}</span>
              <span className="hidden @[440px]/thread:inline">{view.compactLabel}</span>
            </>
          )
        ) : (
          view.compactLabel
        )}
      </span>
    </span>
  );
}

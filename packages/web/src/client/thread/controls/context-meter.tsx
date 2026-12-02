import { cn } from '@/lib/utils.ts';
import type { Message } from '../../../shared/api.ts';
import { contextDisplay, liveContext } from '../../lib/context-usage.ts';

/**
 * How full the harness's context window is, shown in the composer.
 *
 * Renders nothing until a harness has reported a reading: an empty meter would
 * imply a window we know nothing about. While a turn streams the figure includes
 * an estimate of the reply (see lib/context-usage.ts), so the bar moves during a
 * long answer instead of jumping once it ends.
 */
export function ContextMeter({ messages, busy }: { messages: readonly Message[]; busy: boolean }) {
  const reading = liveContext(messages, busy);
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
        ? 'bg-status-warning'
        : 'bg-muted-foreground/50';

  const estimate = busy ? ' (includes an estimate of the streaming reply)' : '';
  const title = view.hasPercent
    ? `Context ${view.percentLabel} full: ${view.tokensLabel} of ${view.maxLabel}${estimate}`
    : `Context: ${view.tokensLabel} used, window not reported by this harness${estimate}`;

  return (
    <span className="flex items-center gap-1.5" title={title} data-context-meter="">
      {view.hasPercent ? (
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
      <span className={cn('whitespace-nowrap font-mono text-ui-2xs', tone)}>{view.compactLabel}</span>
    </span>
  );
}

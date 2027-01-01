import type { Session } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Columns } from '@phosphor-icons/react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { SessionLiveState } from './session-live-state.tsx';

export const CompactRowBody = defineSurface('sidebar.compactRow', CompactRowBodyView);

/** Phone row body (15.3): harness mark, title over "folder · time", state at the right edge. */
function CompactRowBodyView({
  session,
  title,
  time,
  selected,
  attentionCount,
  inOpenPane,
  subLine,
}: {
  readonly session: Session;
  readonly title: string;
  readonly time: string;
  readonly selected: boolean;
  readonly attentionCount: number;
  readonly inOpenPane: boolean;
  readonly subLine: string;
}) {
  const meta = [subLine, time].filter((part) => part !== '').join(' · ');
  return (
    <span className="flex w-full min-w-0 items-center gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center">
        <HarnessGlyph
          adapterId={session.adapterId}
          size={20}
          className={cn('shrink-0', selected ? 'text-foreground' : 'text-muted-foreground/80')}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            'truncate text-ui-md text-foreground',
            selected || attentionCount > 0 ? 'font-semibold' : 'font-normal',
          )}
        >
          {title}
        </span>
        {meta === '' && attentionCount === 0 ? null : (
          <span className="flex min-w-0 items-center gap-1.5">
            {attentionCount > 0 ? (
              <SessionLiveState state={session.state} attentionCount={attentionCount} />
            ) : null}
            <span className="truncate text-ui-xs text-muted-foreground tabular-nums">{meta}</span>
          </span>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        {attentionCount > 0 ? null : <SessionLiveState state={session.state} attentionCount={0} />}
        {inOpenPane && !selected ? (
          <span title="Open in split pane" className="inline-flex items-center text-muted-foreground/80">
            <Columns size={12} aria-hidden="true" />
          </span>
        ) : null}
      </span>
    </span>
  );
}

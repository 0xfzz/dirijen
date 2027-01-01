import type { Block } from '@dirijen/web-sdk';
import { LiveAppear, StatusBadge, StatusGlyph } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { lifecycleStatus } from './status.ts';
import { TranscriptBlockCard } from './transcript-block-card.tsx';

type SubagentBlock = Extract<Block, { type: 'subagent' }>;

/** A subagent's lifetime. Its own messages carry `agentId`, so they read apart. */
export function SubagentBlockView({
  block,
  sessionId,
  live = false,
  appearKey,
}: {
  block: SubagentBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const status = lifecycleStatus(block.status);
  const isRunning = block.status === 'running';
  const isFailed = block.status === 'failed';
  return (
    <LiveAppear
      live={live}
      appearKey={appearKey ?? `${sessionId ?? ''}:subagent:${block.agentId}`}
      className="min-w-0"
    >
      <TranscriptBlockCard
        data-block="subagent"
        data-status={block.status}
        className={cn(
          'flex min-w-0 items-center gap-2 px-3 py-2',
          isFailed ? 'border-destructive-border bg-destructive-soft' : isRunning ? 'bg-card' : 'bg-muted/25',
        )}
      >
        <StatusGlyph tone={status.tone} pulse={isRunning} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui-sm font-medium">{block.title ?? 'Helper agent'}</div>
          <div className="truncate type-identifier text-muted-foreground">{block.agentId}</div>
        </div>
        <StatusBadge tone={status.tone} size="sm" showGlyph={false} className="shrink-0">
          {status.label}
        </StatusBadge>
      </TranscriptBlockCard>
    </LiveAppear>
  );
}

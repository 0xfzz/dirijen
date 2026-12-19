import type { Block } from '@dirijen/web-sdk';
import { Badge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CircleNotch, GitBranch, WarningCircle } from '@phosphor-icons/react';
import { lifecycleStatus } from './status.ts';

type SubagentBlock = Extract<Block, { type: 'subagent' }>;

/** A subagent's lifetime. Its own messages carry `agentId`, so they read apart. */
export function SubagentBlockView({ block }: { block: SubagentBlock }) {
  const status = lifecycleStatus(block.status);
  const isRunning = block.status === 'running';
  const isFailed = block.status === 'failed';
  return (
    <div
      data-block="subagent"
      data-status={block.status}
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2',
        isRunning
          ? 'border-border/80 bg-card'
          : isFailed
            ? 'border-destructive-border bg-destructive-soft'
            : 'border-border/60 bg-muted/25',
      )}
    >
      {isRunning ? (
        <CircleNotch size={14} className="shrink-0 animate-spin text-info" aria-hidden="true" />
      ) : isFailed ? (
        <WarningCircle size={14} className="shrink-0 text-destructive" aria-hidden="true" />
      ) : (
        <GitBranch size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-sm font-medium">{block.title ?? 'Helper agent'}</div>
        <div className="truncate font-mono text-ui-2xs text-muted-foreground">{block.agentId}</div>
      </div>
      <Badge variant={status.variant} className="shrink-0">
        {status.label}
      </Badge>
    </div>
  );
}

import { GitBranch } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import type { Block } from '../../shared/api.ts';
import { lifecycleStatus } from './status.ts';

type SubagentBlock = Extract<Block, { type: 'subagent' }>;

/** A subagent's lifetime. Its own messages carry `agentId`, so they read apart. */
export function SubagentBlockView({ block }: { block: SubagentBlock }) {
  const status = lifecycleStatus(block.status);
  return (
    <div
      data-block="subagent"
      className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2"
    >
      {block.status === 'running' ? (
        <span className="size-2 shrink-0 animate-pulse rounded-full bg-info" aria-hidden="true" />
      ) : (
        <GitBranch size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-sm font-medium">{block.title ?? 'Helper agent'}</div>
        <div className="truncate font-mono text-ui-2xs text-muted-foreground">{block.agentId}</div>
      </div>
      <Badge variant={status.variant}>{status.label}</Badge>
    </div>
  );
}

import type { Block } from '../../shared/api.ts';
import { CircleNotch, Robot } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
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
        <CircleNotch size={14} aria-hidden="true" className="animate-spin text-info" />
      ) : (
        <Robot size={14} aria-hidden="true" className="text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-sm font-medium">{block.title ?? 'Subagent'}</div>
        <div className="truncate font-mono text-ui-2xs text-muted-foreground">{block.agentId}</div>
      </div>
      <Badge variant={status.variant}>{status.label}</Badge>
    </div>
  );
}

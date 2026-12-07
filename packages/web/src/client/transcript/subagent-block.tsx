import type { Block } from '@dirijen/web-sdk';
import { Badge } from '@dirijen/web-sdk/ui';
import { CircleNotch, GitBranch } from '@phosphor-icons/react';
import { lifecycleStatus } from './status.ts';

type SubagentBlock = Extract<Block, { type: 'subagent' }>;

/** A subagent's lifetime. Its own messages carry `agentId`, so they read apart. */
export function SubagentBlockView({ block }: { block: SubagentBlock }) {
  const status = lifecycleStatus(block.status);
  return (
    <div
      data-block="subagent"
      className="flex items-center gap-2 rounded-lg border border-border/80 bg-card px-3 py-2"
    >
      {block.status === 'running' ? (
        <CircleNotch
          size={14}
          weight="duotone"
          className="shrink-0 animate-spin text-info"
          aria-hidden="true"
        />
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

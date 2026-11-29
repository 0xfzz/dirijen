import type { Block } from '../../shared/api.ts';
import { CaretDown, CaretRight, CircleNotch, Clock } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import { lifecycleStatus } from './status.ts';

type TaskBlock = Extract<Block, { type: 'task' }>;

/** A background task with its output as it arrives. */
export function TaskBlockView({ block }: { block: TaskBlock }) {
  const status = lifecycleStatus(block.status);
  const hasOutput = (block.output ?? '') !== '';
  return (
    <Collapsible data-block="task" className="overflow-hidden rounded-lg border border-border bg-card">
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/50">
        {block.status === 'running' ? (
          <CircleNotch size={14} aria-hidden="true" className="shrink-0 animate-spin text-info" />
        ) : (
          <Clock size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate text-ui-sm font-medium">
          {block.title ?? block.taskId}
        </span>
        <Badge variant="outline" className="shrink-0">
          {block.kind ?? 'task'}
        </Badge>
        <Badge variant={status.variant} className="shrink-0">
          {status.label}
        </Badge>
        {hasOutput ? (
          <span className="shrink-0 text-muted-foreground" aria-hidden="true">
            <CaretRight size={12} className="[[data-state=open]_&]:hidden" />
            <CaretDown size={12} className="hidden [[data-state=open]_&]:inline" />
          </span>
        ) : null}
      </CollapsibleTrigger>
      {hasOutput ? (
        <CollapsibleContent className="border-t border-border/60">
          <pre className="max-h-64 overflow-auto p-3 font-mono text-ui-xs leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {block.output}
          </pre>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

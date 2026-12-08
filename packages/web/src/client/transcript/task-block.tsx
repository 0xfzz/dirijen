import type { Block } from '@dirijen/web-sdk';
import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dirijen/web-sdk/ui';
import { CaretRight, CircleNotch } from '@phosphor-icons/react';
import { lifecycleStatus } from './status.ts';

type TaskBlock = Extract<Block, { type: 'task' }>;

/** A background task with its output as it arrives. */
export function TaskBlockView({ block }: { block: TaskBlock }) {
  const status = lifecycleStatus(block.status);
  const hasOutput = (block.output ?? '') !== '';
  return (
    <Collapsible data-block="task" className="overflow-hidden rounded-lg border border-border bg-card">
      <CollapsibleTrigger className="group/trig flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/50">
        {block.status === 'running' ? (
          <CircleNotch
            size={13}
            weight="duotone"
            className="shrink-0 animate-spin text-info"
            aria-hidden="true"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate text-ui-sm font-medium">{block.title ?? block.taskId}</span>
        <Badge variant="outline" className="shrink-0">
          {block.kind ?? 'task'}
        </Badge>
        <Badge variant={status.variant} className="shrink-0">
          {status.label}
        </Badge>
        {hasOutput ? (
          <CaretRight
            size={13}
            className="shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trig:rotate-90"
            aria-hidden="true"
          />
        ) : null}
      </CollapsibleTrigger>
      {hasOutput ? (
        <CollapsibleContent className="border-t border-border/60">
          <pre
            data-no-swipe="true"
            className="max-h-64 overflow-auto overscroll-x-contain p-3 font-mono text-ui-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {block.output}
          </pre>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

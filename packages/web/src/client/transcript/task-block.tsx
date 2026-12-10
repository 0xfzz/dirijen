import type { Block } from '@dirijen/web-sdk';
import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, CircleNotch, WarningCircle } from '@phosphor-icons/react';
import { lifecycleStatus } from './status.ts';

type TaskBlock = Extract<Block, { type: 'task' }>;

/** A background task with its output as it arrives. */
export function TaskBlockView({ block }: { block: TaskBlock }) {
  const status = lifecycleStatus(block.status);
  const hasOutput = (block.output ?? '') !== '';
  const isRunning = block.status === 'running';
  const isFailed = block.status === 'failed';
  const showAsCard = isRunning || isFailed;
  return (
    <Collapsible
      data-block="task"
      data-status={block.status}
      defaultOpen={isFailed}
      className={cn(
        'group/root overflow-hidden transition-colors',
        showAsCard
          ? cn('rounded-xl border bg-card', isFailed ? 'border-destructive/35' : 'border-border/80')
          : 'rounded-lg data-[state=open]:border data-[state=open]:border-border data-[state=open]:bg-card',
      )}
    >
      <CollapsibleTrigger
        disabled={!hasOutput}
        className={cn(
          'group/trig flex w-full items-center gap-2 text-left transition-colors',
          showAsCard
            ? 'px-3 py-2'
            : 'rounded-md px-1 py-1 group-data-[state=open]/root:px-3 group-data-[state=open]/root:py-2',
          hasOutput ? (showAsCard ? 'hover:bg-accent/50' : 'hover:bg-muted/35') : 'cursor-default',
        )}
      >
        {isRunning ? (
          <CircleNotch size={13} className="shrink-0 animate-spin text-info" aria-hidden="true" />
        ) : isFailed ? (
          <WarningCircle size={13} className="shrink-0 text-destructive" aria-hidden="true" />
        ) : null}
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-ui-sm font-medium',
            showAsCard ? 'text-foreground' : 'text-foreground/85',
          )}
        >
          {block.title ?? block.taskId}
        </span>
        <Badge variant="outline" size="sm" className="shrink-0">
          {block.kind ?? 'task'}
        </Badge>
        <Badge variant={status.variant} size="sm" className="shrink-0">
          {status.label}
        </Badge>
        {hasOutput ? (
          <CaretRight
            size={12}
            className="shrink-0 text-muted-foreground opacity-60 transition-transform group-data-[state=open]/trig:rotate-90 touch-or-compact:opacity-60"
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

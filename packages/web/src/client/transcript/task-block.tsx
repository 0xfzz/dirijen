import type { Block } from '@dirijen/web-sdk';
import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, CircleNotch, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { formatElapsed } from '../thread/running-tasks.ts';
import { lifecycleStatus } from './status.ts';

type TaskBlock = Extract<Block, { type: 'task' }>;

/** Re-render once a second while a task runs, so its age stays honest. */
function useNowWhileRunning(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/**
 * A background task with its output as it arrives.
 *
 * Expandable whenever there is anything to explain — a running or failed
 * task always is, even before its first output byte: the expansion answers
 * "what is this thing?" (command, ids, kind, age) instead of leaving a
 * bare `running` badge the reader cannot inspect. `startedAt` is the
 * carrying message's timestamp, threaded through `BlockView`.
 */
export function TaskBlockView({ block, startedAt }: { block: TaskBlock; startedAt?: number | undefined }) {
  const status = lifecycleStatus(block.status);
  const hasOutput = (block.output ?? '') !== '';
  const isRunning = block.status === 'running';
  const isFailed = block.status === 'failed';
  const showAsCard = isRunning || isFailed;
  const command = block.title !== undefined && block.title !== block.taskId ? block.title : undefined;
  const expandable = isRunning || isFailed || hasOutput || command !== undefined;
  const now = useNowWhileRunning(isRunning);
  const elapsedMs = startedAt !== undefined && startedAt > 0 ? now - startedAt : undefined;
  return (
    <Collapsible
      data-block="task"
      data-status={block.status}
      data-task-id={block.taskId}
      defaultOpen={isFailed}
      className={cn(
        'group/root overflow-hidden transition-colors',
        showAsCard
          ? cn('rounded-xl border bg-card', isFailed ? 'border-destructive-border' : 'border-border/80')
          : 'rounded-lg data-[state=open]:border data-[state=open]:border-border data-[state=open]:bg-card',
      )}
    >
      <CollapsibleTrigger
        disabled={!expandable}
        className={cn(
          'group/trig flex w-full items-center gap-2 text-left transition-colors touch-or-compact:min-h-11 focus-visible:ring-inset',
          showAsCard
            ? 'px-3 py-2'
            : 'rounded-md px-1 py-1 group-data-[state=open]/root:px-3 group-data-[state=open]/root:py-2',
          expandable ? (showAsCard ? 'hover:bg-accent/50' : 'hover:bg-muted/35') : 'cursor-default',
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
          title={command ?? block.taskId}
        >
          {block.title ?? block.taskId}
        </span>
        <Badge variant="outline" size="sm" className="shrink-0">
          {block.kind ?? 'task'}
        </Badge>
        <Badge variant={status.variant} size="sm" className="shrink-0">
          {status.label}
        </Badge>
        {expandable ? (
          <CaretRight
            size={12}
            className="shrink-0 text-muted-foreground opacity-60 transition-transform group-data-[state=open]/trig:rotate-90 touch-or-compact:opacity-60"
            aria-hidden="true"
          />
        ) : null}
      </CollapsibleTrigger>
      {expandable ? (
        <CollapsibleContent className="border-t border-border/60">
          <div className="space-y-2.5 p-3">
            {command !== undefined ? (
              <div className="space-y-1">
                <div className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  Command
                </div>
                <p className="font-mono text-ui-xs leading-relaxed break-all whitespace-pre-wrap">
                  {command}
                </p>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-ui-xs text-muted-foreground">
              <span>
                Task ID <span className="font-mono text-foreground">{block.taskId}</span>
              </span>
              <span>
                Kind <span className="text-foreground">{block.kind ?? 'task'}</span>
              </span>
              <span>
                Status <span className="text-foreground">{status.label}</span>
              </span>
              {startedAt !== undefined && startedAt > 0 ? (
                <span>
                  Started <span className="text-foreground">{formatRelativeTime(startedAt)}</span>
                  {isRunning && elapsedMs !== undefined ? ` · running for ${formatElapsed(elapsedMs)}` : null}
                </span>
              ) : null}
            </div>
            {hasOutput ? (
              <pre
                data-no-swipe="true"
                className="max-h-64 overflow-auto overscroll-x-contain rounded-lg bg-muted/40 p-2.5 font-mono text-ui-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {block.output}
              </pre>
            ) : (
              <p className="text-ui-xs text-muted-foreground">
                {isRunning
                  ? 'No output reported yet — the harness has not streamed any for this task.'
                  : 'No output reported for this task.'}
              </p>
            )}
          </div>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

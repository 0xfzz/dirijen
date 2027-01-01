import type { Block } from '@dirijen/web-sdk';
import {
  AnimatedCollapsibleContent,
  Badge,
  CollapsibleTrigger,
  CopyButton,
  LiveAppear,
  StatusBadge,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight } from '@phosphor-icons/react';
import { formatElapsed } from '../thread/running-tasks.ts';
import { useNow } from '../thread/use-now.ts';
import { lifecycleStatus } from './status.ts';
import { ToolText } from './tool-bodies/parts.tsx';
import { TranscriptBlockCollapsible } from './transcript-block-card.tsx';

type TaskBlock = Extract<Block, { type: 'task' }>;

/**
 * A background task with its output as it arrives.
 *
 * Expandable whenever there is anything to explain — a running or failed
 * task always is, even before its first output byte: the expansion answers
 * "what is this thing?" (command, ids, kind, age) instead of leaving a
 * bare `running` badge the reader cannot inspect. `startedAt` is the
 * carrying message's timestamp, threaded through `BlockView`.
 */
export function TaskBlockView({
  block,
  startedAt,
  sessionId,
  live = false,
  appearKey,
}: {
  block: TaskBlock;
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const status = lifecycleStatus(block.status);
  const hasOutput = (block.output ?? '') !== '';
  const isRunning = block.status === 'running';
  const isFailed = block.status === 'failed';
  const showAsCard = isRunning || isFailed;
  const command = block.title !== undefined && block.title !== block.taskId ? block.title : undefined;
  const expandable = isRunning || isFailed || hasOutput || command !== undefined;
  const now = useNow(isRunning);
  const elapsedMs = startedAt !== undefined && startedAt > 0 ? now - startedAt : undefined;
  const resolvedAppearKey = appearKey ?? `${sessionId ?? ''}:task:${block.taskId}`;
  return (
    <LiveAppear live={live} appearKey={resolvedAppearKey} className="min-w-0">
      <TranscriptBlockCollapsible
        card={showAsCard}
        failed={isFailed}
        data-block="task"
        data-status={block.status}
        data-task-id={block.taskId}
        defaultOpen={isFailed || isRunning}
      >
        <CollapsibleTrigger
          disabled={!expandable}
          className={cn(
            'group/trig flex w-full items-center gap-2 text-left transition-colors touch-or-compact:min-h-11 focus-visible:ring-inset',
            showAsCard
              ? 'px-4 py-3'
              : 'rounded-md px-1 py-1 group-data-[state=open]/root:px-3 group-data-[state=open]/root:py-2',
            expandable ? (showAsCard ? 'hover:bg-accent/50' : 'hover:bg-muted/35') : 'cursor-default',
          )}
        >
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
          <StatusBadge
            tone={status.tone}
            size="sm"
            showGlyph={isRunning}
            pulse={isRunning}
            className="shrink-0"
          >
            {status.label}
          </StatusBadge>
          {expandable ? (
            <CaretRight
              size={12}
              className="shrink-0 text-muted-foreground opacity-60 transition-transform group-data-[state=open]/trig:rotate-90 touch-or-compact:opacity-60"
              aria-hidden="true"
            />
          ) : null}
        </CollapsibleTrigger>
        {expandable ? (
          <AnimatedCollapsibleContent>
            <div className="border-t border-border">
              <div className="space-y-2.5 p-3">
                {command !== undefined || hasOutput ? (
                  <div className="min-w-0 overflow-hidden rounded-md border border-border bg-code">
                    {command === undefined ? null : (
                      <div className="flex items-start gap-1 pr-1 coarse:min-h-11">
                        <pre
                          data-no-swipe="true"
                          className="max-h-32 min-w-0 flex-1 overflow-auto p-2.5 type-code whitespace-pre-wrap wrap-anywhere"
                        >
                          <span className="text-muted-foreground select-none">$ </span>
                          {command}
                        </pre>
                        <CopyButton
                          text={command}
                          label="Copy command"
                          iconOnly
                          className="mt-1 shrink-0 coarse:mt-2"
                        />
                      </div>
                    )}
                    {hasOutput ? (
                      <div
                        className={cn(
                          'flex items-start gap-1 pr-1',
                          command !== undefined && 'border-t border-border',
                        )}
                      >
                        <ToolText
                          bare
                          text={block.output ?? ''}
                          label="Copy output"
                          maxLines={30}
                          autoFollowTail
                          streaming={isRunning}
                          maxHeightClass="max-h-64"
                          className="min-w-0 flex-1 text-muted-foreground"
                        />
                        <CopyButton
                          text={block.output ?? ''}
                          label="Copy output"
                          iconOnly
                          className="mt-1 shrink-0"
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {hasOutput ? null : (
                  <p className="type-caption text-muted-foreground">
                    {isRunning
                      ? 'No output reported yet — the harness has not streamed any for this task.'
                      : 'No output reported for this task.'}
                  </p>
                )}
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-ui-xs text-muted-foreground">
                  <span>
                    Task ID <span className="type-identifier text-foreground">{block.taskId}</span>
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
                      {isRunning && elapsedMs !== undefined
                        ? ` · running for ${formatElapsed(elapsedMs)}`
                        : null}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          </AnimatedCollapsibleContent>
        ) : null}
      </TranscriptBlockCollapsible>
    </LiveAppear>
  );
}

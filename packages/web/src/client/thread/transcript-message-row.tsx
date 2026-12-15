import type { Block, Message } from '@dirijen/web-sdk';
import {
  AttachmentStrip,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowBendUpLeft, CaretRight, CircleNotch, Info } from '@phosphor-icons/react';
import { memo, useEffect, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { displayModelName } from '../lib/live-values.ts';
import { loadPromptInComposer } from '../lib/prompt-drafts.ts';
import { BlockView } from '../transcript/block-view.tsx';
import { usageNumber } from '../transcript/status.ts';
import {
  type DiffBlock,
  foldLinkedDiffs,
  isActiveOrFailed,
  segmentBlocks,
  summarizeActivityGroup,
} from './transcript-segments.ts';

const ACTIVITY_WINDOW_SIZE = 40;

const MESSAGE_ROW_STYLE = { contentVisibility: 'auto', containIntrinsicSize: 'auto 96px' } as const;

function ActivityGroup({
  blocks,
  diffsByToolId,
  startedAt,
}: {
  blocks: readonly Block[];
  diffsByToolId: ReadonlyMap<string, readonly DiffBlock[]>;
  /** The carrying message's timestamp, for ageing its running tasks. */
  startedAt?: number | undefined;
}) {
  const hasAttention = blocks.some(isActiveOrFailed);
  const [open, setOpen] = useState(hasAttention);
  const [showThoughts, setShowThoughts] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(ACTIVITY_WINDOW_SIZE);

  useEffect(() => {
    if (hasAttention) setOpen(true);
  }, [hasAttention]);

  const summary = summarizeActivityGroup(blocks);
  const { failedCount: failed, running, unsettled, thinkingCount, toolCount } = summary;
  const canFilterThoughts = thinkingCount >= 3 && toolCount > 0;
  const filteredBlocks =
    open && canFilterThoughts && !showThoughts ? blocks.filter((b) => b.type !== 'thinking') : blocks;
  const renderedBlocks = open ? filteredBlocks.slice(0, visibleLimit) : [];
  const remainingCount = open ? Math.max(0, filteredBlocks.length - visibleLimit) : 0;

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-block="activity_group"
      className={cn(
        'overflow-hidden transition-colors',
        running || failed > 0
          ? cn('rounded-xl border bg-card', failed > 0 ? 'border-destructive/35' : 'border-border/80')
          : 'min-w-0',
      )}
    >
      <CollapsibleTrigger
        className={cn(
          'group/trig flex w-full items-center gap-2 text-left transition-colors',
          running || failed > 0
            ? 'px-3 py-2 hover:bg-accent/40'
            : 'rounded-md px-1 py-1 text-muted-foreground hover:bg-muted/35 hover:text-foreground',
        )}
      >
        {running ? (
          <CircleNotch size={13} className="shrink-0 animate-spin text-info" aria-hidden="true" />
        ) : (
          <CaretRight
            size={12}
            className="shrink-0 text-muted-foreground opacity-60 transition-transform group-data-[state=open]/trig:rotate-90 touch-or-compact:opacity-60"
            aria-hidden="true"
          />
        )}
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-ui-sm',
            running || failed > 0 || unsettled ? 'font-medium text-foreground' : 'font-normal',
          )}
        >
          {summary.label}
        </span>
        {failed > 0 ? (
          <Badge variant="destructive-subtle" size="sm">
            {failed} failed
          </Badge>
        ) : null}
      </CollapsibleTrigger>
      <CollapsibleContent
        className={cn(
          running || failed > 0
            ? 'space-y-1.5 border-t border-border/50 p-2'
            : 'mt-1 ml-2 space-y-1 border-l border-border/70 py-0.5 pl-3',
        )}
      >
        {canFilterThoughts ? (
          <div className="flex items-center justify-between pb-1 text-ui-2xs text-subtle-foreground">
            <span>
              {showThoughts ? `Showing ${thinkingCount} thoughts` : `${thinkingCount} thoughts hidden`}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setShowThoughts((prev) => !prev)}
              className="h-auto rounded px-1.5 py-0.5 text-ui-2xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            >
              {showThoughts ? 'Hide thoughts' : 'Show thoughts'}
            </Button>
          </div>
        ) : null}
        {renderedBlocks.map((block, offset) => (
          <BlockView
            // biome-ignore lint/suspicious/noArrayIndexKey: positional block identity
            key={offset}
            block={block}
            linkedDiffs={block.type === 'tool_call' ? diffsByToolId.get(block.id) : undefined}
            startedAt={startedAt}
          />
        ))}
        {remainingCount > 0 ? (
          <div className="flex items-center gap-2 pt-1 text-ui-2xs">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setVisibleLimit((prev) => prev + ACTIVITY_WINDOW_SIZE)}
              className="h-auto rounded px-1.5 py-0.5 text-ui-2xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            >
              Show {Math.min(remainingCount, ACTIVITY_WINDOW_SIZE)} more ({remainingCount} remaining)
            </Button>
            {remainingCount > ACTIVITY_WINDOW_SIZE ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setVisibleLimit(filteredBlocks.length)}
                className="h-auto rounded px-1.5 py-0.5 text-ui-2xs text-subtle-foreground hover:bg-muted/50 hover:text-foreground"
              >
                Show all
              </Button>
            ) : null}
          </div>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

function messagePlainText(message: Message): string {
  return message.blocks
    .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n')
    .trim();
}

function formatUsageSummary(block: Extract<Block, { type: 'usage' }>): string | null {
  const parts: string[] = [];
  if (block.inputTokens !== undefined) parts.push(`in ${usageNumber(block.inputTokens)}`);
  if (block.outputTokens !== undefined) parts.push(`out ${usageNumber(block.outputTokens)}`);
  if (block.cachedInputTokens !== undefined) parts.push(`cached ${usageNumber(block.cachedInputTokens)}`);
  if (block.contextTokens !== undefined) {
    parts.push(
      block.contextWindow === undefined
        ? `ctx ${usageNumber(block.contextTokens)}`
        : `ctx ${usageNumber(block.contextTokens)}/${usageNumber(block.contextWindow)}`,
    );
  }
  if (block.costUsd !== undefined) parts.push(`$${block.costUsd.toFixed(4)}`);
  return parts.length === 0 ? null : parts.join(' · ');
}

export const MessageRow = memo(function MessageRow({
  message,
  resolveAttachmentUrl,
}: {
  message: Message;
  resolveAttachmentUrl?: ((url: string) => string) | undefined;
}) {
  const isUser = message.role === 'user';
  const isSubagent = message.agentId !== undefined;

  const attachments = message.attachments ?? [];
  const hasAttachments = attachments.length > 0;
  const hideSyntheticBody = isUser && hasAttachments && message.syntheticText === true;

  const plainText = messagePlainText(message);
  const trailingBlock = message.blocks.at(-1);
  const trailingUsage =
    !isUser && trailingBlock !== undefined && trailingBlock.type === 'usage' ? trailingBlock : null;
  const rawDisplayBlocks = trailingUsage === null ? message.blocks : message.blocks.slice(0, -1);
  const { blocks: displayBlocks, diffsByToolId } = isUser
    ? { blocks: rawDisplayBlocks, diffsByToolId: new Map<string, DiffBlock[]>() }
    : foldLinkedDiffs(rawDisplayBlocks);
  const segments = isUser ? null : segmentBlocks(displayBlocks);
  const usageText = trailingUsage === null ? null : formatUsageSummary(trailingUsage);
  const timeText = message.at > 0 ? formatRelativeTime(message.at) : '';
  const cleanModel = message.model !== undefined ? displayModelName(message.model) : null;
  const detailsTooltip = [cleanModel, usageText].filter(Boolean).join(' · ');

  return (
    <div
      data-message-id={message.id}
      data-role={message.role}
      data-agent-id={message.agentId ?? undefined}
      style={MESSAGE_ROW_STYLE}
      className={isUser ? 'group flex min-w-0 justify-end' : 'group flex min-w-0 justify-start'}
    >
      <DisplayTarget
        input={{
          id: `msg:${message.id}`,
          domain: 'transcript.message',
          kind: message.role,
          surface: 'transcript',
          payload: message,
          context: { message, compact: false },
        }}
        fallback={
          <div
            className={[
              'min-w-0',
              isUser ? 'flex max-w-[92%] @[420px]/thread:max-w-[85%] flex-col items-end gap-2' : 'w-full',
              isSubagent ? 'border-l-2 border-border pl-3' : '',
            ].join(' ')}
          >
            {isSubagent ? (
              <div className="mb-1 flex items-center gap-1.5 text-ui-2xs text-muted-foreground">
                <Badge variant="outline">Agent</Badge>
                <span className="truncate font-mono">{message.agentId}</span>
              </div>
            ) : null}

            {hasAttachments ? (
              <AttachmentStrip
                variant="transcript"
                align={isUser ? 'end' : 'start'}
                resolveUrl={resolveAttachmentUrl}
                className="max-w-full"
                items={attachments.map((att, index) => ({
                  key: att.id ?? `${message.id}-att-${index}`,
                  name: att.name,
                  mediaType: att.mediaType,
                  size: att.size,
                  previewUrl:
                    att.previewUrl ??
                    (att.uri?.startsWith('data:') || att.uri?.startsWith('http') ? att.uri : undefined),
                }))}
              />
            ) : null}

            {hideSyntheticBody ? null : (
              <div
                className={
                  isUser
                    ? 'min-w-0 max-w-full space-y-2 rounded-2xl bg-secondary px-4 py-2.5 text-secondary-foreground shadow-elev-1'
                    : 'min-w-0 max-w-full space-y-2.5'
                }
              >
                {message.blocks.length === 0 ? (
                  <div className="text-ui-sm text-muted-foreground">(empty message)</div>
                ) : isUser || segments === null ? (
                  message.blocks.map((block, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: block position inside message is identity
                    <BlockView key={index} block={block} plain startedAt={message.at} />
                  ))
                ) : (
                  segments.map((seg) =>
                    seg.kind === 'activity_group' ? (
                      <ActivityGroup
                        key={`grp-${seg.startIndex}`}
                        blocks={seg.blocks}
                        diffsByToolId={diffsByToolId}
                        startedAt={message.at}
                      />
                    ) : (
                      <BlockView
                        key={`blk-${seg.startIndex}`}
                        block={seg.block}
                        linkedDiffs={
                          seg.block.type === 'tool_call' ? diffsByToolId.get(seg.block.id) : undefined
                        }
                        startedAt={message.at}
                      />
                    ),
                  )
                )}
              </div>
            )}

            {!isUser && (plainText !== '' || timeText !== '' || detailsTooltip !== '') ? (
              <div className="mt-1.5 flex items-center gap-2 text-ui-xs text-subtle-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover:opacity-100 focus-within:opacity-100">
                {plainText !== '' ? (
                  <CopyButton
                    text={plainText}
                    label="Copy message"
                    iconSize={12}
                    className="h-6 px-1.5 text-subtle-foreground"
                  />
                ) : null}
                {cleanModel !== null ? <span>{cleanModel}</span> : null}
                {timeText !== '' ? <span>{timeText}</span> : null}
                {detailsTooltip !== '' ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Turn usage metrics"
                        className="size-5 text-subtle-foreground hover:text-foreground"
                      >
                        <Info size={12} aria-hidden="true" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{detailsTooltip}</TooltipContent>
                  </Tooltip>
                ) : null}
              </div>
            ) : isUser && (timeText !== '' || plainText !== '') ? (
              <div className="mt-1 flex items-center justify-end gap-2 text-ui-2xs text-subtle-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover:opacity-100 focus-within:opacity-100">
                {plainText !== '' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Reuse prompt in composer"
                    title="Reuse in composer"
                    onClick={() => loadPromptInComposer(plainText)}
                    className="size-6 text-subtle-foreground hover:text-foreground"
                  >
                    <ArrowBendUpLeft size={12} aria-hidden="true" />
                  </Button>
                ) : null}
                {timeText !== '' ? <span>{timeText}</span> : null}
              </div>
            ) : null}
          </div>
        }
      />
    </div>
  );
});

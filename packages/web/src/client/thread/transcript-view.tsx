import { ArrowDown, CaretRight, ChatCircleDots } from '@phosphor-icons/react';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AttachmentStrip } from '@/components/attachment-strip.tsx';
import { CopyButton } from '@/components/copy-button.tsx';
import { EmptyState } from '@/components/empty-state.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import type { Block, Message } from '../../shared/api.ts';
import { formatRelativeTime } from '../lib/format.ts';
import { BlockView } from '../transcript/block-view.tsx';
import { usageNumber } from '../transcript/status.ts';

interface TranscriptViewProps {
  messages: readonly Message[];
  loading: boolean;
  busy?: boolean;
  hasOlder?: boolean | undefined;
  loadingOlder?: boolean | undefined;
  onLoadOlder?: (() => void) | undefined;
  resolveAttachmentUrl?: ((url: string) => string) | undefined;
}

/** Distance from the bottom, in px, that still counts as "pinned". */
const PIN_THRESHOLD = 48;

const ACTIVITY_TYPES = new Set<Block['type']>(['tool_call', 'thinking', 'task', 'subagent']);

function isActivityBlock(block: Block): boolean {
  return typeof block === 'object' && block !== null && ACTIVITY_TYPES.has(block.type);
}

function isActiveOrFailed(block: Block): boolean {
  if (block.type === 'tool_call') {
    return block.status === 'pending' || block.status === 'in_progress' || block.status === 'failed';
  }
  if (block.type === 'task' || block.type === 'subagent') {
    return block.status === 'running' || block.status === 'failed';
  }
  return false;
}

type Segment =
  | { kind: 'single'; block: Block; startIndex: number }
  | { kind: 'activity_group'; blocks: Block[]; startIndex: number };

/**
 * Group runs of 3+ consecutive activity blocks (tool calls, thinking, tasks)
 * so huge agent turns don't bury the conversation in 50+ identical rows.
 * Runs of 1-2 blocks stay directly visible.
 */
function segmentBlocks(blocks: readonly Block[]): Segment[] {
  const segments: Segment[] = [];
  let i = 0;
  while (i < blocks.length) {
    const current = blocks[i] as Block;
    if (!isActivityBlock(current)) {
      segments.push({ kind: 'single', block: current, startIndex: i });
      i += 1;
      continue;
    }

    const start = i;
    const run: Block[] = [];
    while (i < blocks.length && isActivityBlock(blocks[i] as Block)) {
      run.push(blocks[i] as Block);
      i += 1;
    }

    if (run.length >= 3) {
      segments.push({ kind: 'activity_group', blocks: run, startIndex: start });
    } else {
      run.forEach((block, offset) => {
        segments.push({ kind: 'single', block, startIndex: start + offset });
      });
    }
  }
  return segments;
}

function ActivityGroup({ blocks }: { blocks: readonly Block[] }) {
  const hasAttention = blocks.some(isActiveOrFailed);
  const [open, setOpen] = useState(hasAttention);

  useEffect(() => {
    if (hasAttention) setOpen(true);
  }, [hasAttention]);

  const tools = blocks.filter((b) => b.type === 'tool_call');
  const thinking = blocks.filter((b) => b.type === 'thinking').length;
  const failed = blocks.filter((b) => 'status' in b && b.status === 'failed').length;
  const running = blocks.some(
    (b) =>
      (b.type === 'tool_call' && (b.status === 'in_progress' || b.status === 'pending')) ||
      ((b.type === 'task' || b.type === 'subagent') && b.status === 'running'),
  );

  const summaryParts: string[] = [];
  if (tools.length > 0) summaryParts.push(`${tools.length} tool${tools.length === 1 ? '' : 's'}`);
  if (thinking > 0) summaryParts.push(`${thinking} thinking`);
  const other = blocks.length - tools.length - thinking;
  if (other > 0) summaryParts.push(`${other} step${other === 1 ? '' : 's'}`);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-block="activity_group"
      className="overflow-hidden rounded-lg border border-border/70 bg-muted/20"
    >
      <CollapsibleTrigger className="group/trig flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/40">
        {running ? (
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-info" aria-hidden="true" />
        ) : (
          <CaretRight
            size={13}
            className="shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trig:rotate-90"
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground">
          {running ? 'Running steps' : 'Steps'} · {summaryParts.join(', ')}
        </span>
        {failed > 0 ? (
          <Badge variant="destructive-subtle" size="sm">
            {failed} failed
          </Badge>
        ) : !running ? (
          <Badge variant="secondary" size="sm">
            {blocks.length} done
          </Badge>
        ) : null}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-1.5 border-t border-border/50 p-2">
        {blocks.map((block, offset) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional block identity
          <BlockView key={offset} block={block} />
        ))}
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

const MessageRow = memo(function MessageRow({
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
  const displayBlocks = trailingUsage === null ? message.blocks : message.blocks.slice(0, -1);
  const segments = isUser ? null : segmentBlocks(displayBlocks);
  const usageText = trailingUsage === null ? null : formatUsageSummary(trailingUsage);
  const timeText = message.at > 0 ? formatRelativeTime(message.at) : '';

  return (
    <div
      data-role={message.role}
      data-agent-id={message.agentId ?? undefined}
      className={isUser ? 'group flex justify-end' : 'group flex justify-start'}
    >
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
                ? 'space-y-2 rounded-2xl bg-secondary px-4 py-2.5 text-secondary-foreground shadow-card'
                : 'space-y-2.5'
            }
          >
            {message.blocks.length === 0 ? (
              <div className="text-ui-sm text-muted-foreground">(empty message)</div>
            ) : isUser || segments === null ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: block position inside message is identity
              message.blocks.map((block, index) => <BlockView key={index} block={block} plain />)
            ) : (
              segments.map((seg) =>
                seg.kind === 'activity_group' ? (
                  <ActivityGroup key={`grp-${seg.startIndex}`} blocks={seg.blocks} />
                ) : (
                  <BlockView key={`blk-${seg.startIndex}`} block={seg.block} />
                ),
              )
            )}
          </div>
        )}

        {!isUser &&
        (usageText !== null || message.model !== undefined || plainText !== '' || timeText !== '') ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-ui-2xs text-subtle-foreground">
            {message.model !== undefined ? <span className="font-mono">{message.model}</span> : null}
            {usageText !== null ? (
              <span data-block="usage" className="font-mono">
                {usageText}
              </span>
            ) : null}
            {timeText !== '' ? <span>{timeText}</span> : null}
            {plainText !== '' ? (
              <CopyButton
                text={plainText}
                label="Copy message"
                iconSize={12}
                className="text-subtle-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
              />
            ) : null}
          </div>
        ) : isUser && timeText !== '' ? (
          <div className="mt-1 flex justify-end text-ui-2xs text-subtle-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover:opacity-100">
            {timeText}
          </div>
        ) : null}
      </div>
    </div>
  );
});

/**
 * The scrolling thread.
 *
 * Stays pinned to the bottom while the user is there, and offers a jump-to-latest
 * button the moment they scroll up — so streaming text never yanks the view away
 * from something they are reading.
 */
export function TranscriptView({
  messages,
  loading,
  busy = false,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  resolveAttachmentUrl,
}: TranscriptViewProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [pinned, setPinned] = useState(true);

  const scrollToBottom = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    node.scrollTop = node.scrollHeight;
  }, []);

  const onScroll = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    const next = distance <= PIN_THRESHOLD;
    pinnedRef.current = next;
    setPinned(next);
  }, []);

  // Re-pin after new content only when the user has not scrolled away.
  useLayoutEffect(() => {
    void messages;
    if (pinned) scrollToBottom();
  }, [messages, pinned, scrollToBottom]);

  // Keep pinned when async blocks (e.g. inline attention cards) resize in place.
  useEffect(() => {
    const inner = innerRef.current;
    if (inner === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) scrollToBottom();
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  // The first paint of a loaded thread should start at the bottom.
  useEffect(() => {
    if (!loading) scrollToBottom();
  }, [loading, scrollToBottom]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        data-slot="transcript"
        className="h-full overflow-y-auto overscroll-contain"
      >
        <div
          ref={innerRef}
          className="mx-auto w-full max-w-[var(--chat-content-max-width)] space-y-6 px-4 pt-6 pb-14 max-compact:px-3"
        >
          {hasOlder ? (
            <div className="flex justify-center">
              <Button type="button" variant="outline" size="sm" onClick={onLoadOlder} disabled={loadingOlder}>
                {loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}
              </Button>
            </div>
          ) : null}
          {loading && messages.length === 0 ? (
            <div className="space-y-4 py-8">
              <div className="flex justify-end">
                <Skeleton className="h-10 w-56 rounded-2xl" />
              </div>
              <div className="space-y-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-1/2" />
              </div>
              <div className="text-center text-ui-xs text-muted-foreground">Loading conversation…</div>
            </div>
          ) : messages.length === 0 ? (
            <div className="py-8">
              <EmptyState
                size="compact"
                surface="card"
                icon={<ChatCircleDots size={18} aria-hidden="true" />}
                title="No messages yet"
                hint="Send a prompt below to get started."
              />
            </div>
          ) : (
            messages.map((message) => (
              <MessageRow key={message.id} message={message} resolveAttachmentUrl={resolveAttachmentUrl} />
            ))
          )}
          {busy ? (
            <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
              <span className="size-2 shrink-0 animate-pulse rounded-full bg-info" aria-hidden="true" />
              <span>Working…</span>
            </div>
          ) : null}
        </div>
      </div>
      {pinned ? null : (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            type="button"
            size="sm"
            variant="outline"
            shape="pill"
            className="pointer-events-auto gap-1.5 bg-background/95 shadow-raised backdrop-blur-xs"
            onClick={() => {
              pinnedRef.current = true;
              setPinned(true);
              scrollToBottom();
            }}
          >
            <ArrowDown size={13} weight="bold" aria-hidden="true" />
            <span>Jump to latest</span>
          </Button>
        </div>
      )}
    </div>
  );
}

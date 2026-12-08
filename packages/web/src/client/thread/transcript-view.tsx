import type { Block, Message } from '@dirijen/web-sdk';
import {
  AttachmentStrip,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  EmptyState,
  Skeleton,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { ArrowBendUpLeft, ArrowDown, CaretRight, ChatCircleDots, CircleNotch } from '@phosphor-icons/react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { loadPromptInComposer } from '../lib/prompt-drafts.ts';
import { BlockView } from '../transcript/block-view.tsx';
import { usageNumber } from '../transcript/status.ts';

interface TranscriptViewProps {
  messages: readonly Message[];
  loading: boolean;
  busy?: boolean;
  hasOlder?: boolean | undefined;
  loadingOlder?: boolean | undefined;
  initialVisibleCount?: number | undefined;
  onLoadOlder?: (() => void) | undefined;
  resolveAttachmentUrl?: ((url: string) => string) | undefined;
}

/** Distance from the bottom, in px, that still counts as "pinned" (exceeds pb-16 = 64px padding). */
const PIN_THRESHOLD = 72;
const INITIAL_VISIBLE_MESSAGES = 60;
const VISIBLE_WINDOW_STEP = 60;
const MESSAGE_ROW_STYLE = { contentVisibility: 'auto', containIntrinsicSize: 'auto 96px' } as const;

function distanceFromBottom(node: HTMLElement): number {
  return node.scrollHeight - node.scrollTop - node.clientHeight;
}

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

type DiffBlock = Extract<Block, { type: 'diff' }>;

/**
 * Attach sibling `diff` blocks carrying a `toolId` to their owning `tool_call`
 * inside the same message so harnesses like Codex render diffs inside one card
 * while orphan/unlinked diffs remain standalone `DiffBlockView` cards.
 */
function foldLinkedDiffs(blocks: readonly Block[]): {
  blocks: readonly Block[];
  diffsByToolId: Map<string, DiffBlock[]>;
} {
  const toolIds = new Set<string>();
  for (const block of blocks) {
    if (typeof block === 'object' && block !== null && block.type === 'tool_call') {
      toolIds.add(block.id);
    }
  }
  if (toolIds.size === 0) return { blocks, diffsByToolId: new Map() };

  const diffsByToolId = new Map<string, DiffBlock[]>();
  const filtered: Block[] = [];
  for (const block of blocks) {
    if (
      typeof block === 'object' &&
      block !== null &&
      block.type === 'diff' &&
      block.toolId !== undefined &&
      toolIds.has(block.toolId)
    ) {
      const existing = diffsByToolId.get(block.toolId);
      if (existing) existing.push(block);
      else diffsByToolId.set(block.toolId, [block]);
      continue;
    }
    filtered.push(block);
  }
  return diffsByToolId.size > 0 ? { blocks: filtered, diffsByToolId } : { blocks, diffsByToolId };
}

function ActivityGroup({
  blocks,
  diffsByToolId,
}: {
  blocks: readonly Block[];
  diffsByToolId: ReadonlyMap<string, readonly DiffBlock[]>;
}) {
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
          <CircleNotch
            size={13}
            weight="duotone"
            className="shrink-0 animate-spin text-info"
            aria-hidden="true"
          />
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
          <BlockView
            // biome-ignore lint/suspicious/noArrayIndexKey: positional block identity
            key={offset}
            block={block}
            linkedDiffs={block.type === 'tool_call' ? diffsByToolId.get(block.id) : undefined}
          />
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
  const rawDisplayBlocks = trailingUsage === null ? message.blocks : message.blocks.slice(0, -1);
  const { blocks: displayBlocks, diffsByToolId } = isUser
    ? { blocks: rawDisplayBlocks, diffsByToolId: new Map<string, DiffBlock[]>() }
    : foldLinkedDiffs(rawDisplayBlocks);
  const segments = isUser ? null : segmentBlocks(displayBlocks);
  const usageText = trailingUsage === null ? null : formatUsageSummary(trailingUsage);
  const timeText = message.at > 0 ? formatRelativeTime(message.at) : '';

  return (
    <div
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
                  // biome-ignore lint/suspicious/noArrayIndexKey: block position inside message is identity
                  message.blocks.map((block, index) => <BlockView key={index} block={block} plain />)
                ) : (
                  segments.map((seg) =>
                    seg.kind === 'activity_group' ? (
                      <ActivityGroup
                        key={`grp-${seg.startIndex}`}
                        blocks={seg.blocks}
                        diffsByToolId={diffsByToolId}
                      />
                    ) : (
                      <BlockView
                        key={`blk-${seg.startIndex}`}
                        block={seg.block}
                        linkedDiffs={
                          seg.block.type === 'tool_call' ? diffsByToolId.get(seg.block.id) : undefined
                        }
                      />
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
  initialVisibleCount = INITIAL_VISIBLE_MESSAGES,
  onLoadOlder,
  resolveAttachmentUrl,
}: TranscriptViewProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [pinned, setPinned] = useState(true);
  const metricsRef = useRef({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 });
  const scrollBoxRef = useRef({ clientHeight: 0, scrollHeight: 0 });
  const jumpingRef = useRef(false);
  const jumpRafRef = useRef<number | null>(null);
  const layoutSettlingRef = useRef(false);
  const layoutRafRef = useRef<number | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(initialVisibleCount);
  const prevFirstMsgIdRef = useRef<string | null>(null);
  const pendingExpandHeightRef = useRef<number | null>(null);

  const firstMsgId = messages[0]?.id ?? null;
  if (firstMsgId !== prevFirstMsgIdRef.current) {
    prevFirstMsgIdRef.current = firstMsgId;
    pendingExpandHeightRef.current = null;
    if (visibleLimit !== initialVisibleCount) {
      setVisibleLimit(initialVisibleCount);
    }
  }

  const hiddenCount = Math.max(0, messages.length - visibleLimit);
  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(hiddenCount) : messages),
    [hiddenCount, messages],
  );

  const showEarlier = useCallback((): void => {
    const node = scrollerRef.current;
    if (node !== null && pendingExpandHeightRef.current === null) {
      pendingExpandHeightRef.current = node.scrollHeight;
    }
    setVisibleLimit((prev) => prev + VISIBLE_WINDOW_STEP);
  }, []);

  const snapToBottom = useCallback((stopMomentum = false): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    if (stopMomentum && typeof node.scrollTo === 'function') {
      // `instant` aborts active WebKit touch momentum / smooth scrolls instead of gliding back up.
      node.scrollTo({ top: node.scrollHeight, behavior: 'instant' });
    }
    node.scrollTop = node.scrollHeight;
    metricsRef.current = {
      scrollTop: node.scrollTop,
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
    };
  }, []);

  const cancelJump = useCallback((): void => {
    jumpingRef.current = false;
    if (jumpRafRef.current !== null) {
      cancelAnimationFrame(jumpRafRef.current);
      jumpRafRef.current = null;
    }
  }, []);

  const cancelLayoutSettle = useCallback((): void => {
    layoutSettlingRef.current = false;
    if (layoutRafRef.current !== null) {
      cancelAnimationFrame(layoutRafRef.current);
      layoutRafRef.current = null;
    }
  }, []);

  const cancelUserScroll = useCallback((): void => {
    cancelJump();
    cancelLayoutSettle();
  }, [cancelJump, cancelLayoutSettle]);

  const scheduleLayoutSnap = useCallback((): void => {
    layoutSettlingRef.current = true;
    snapToBottom();
    if (layoutRafRef.current !== null) {
      cancelAnimationFrame(layoutRafRef.current);
      layoutRafRef.current = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      layoutRafRef.current = requestAnimationFrame(() => {
        layoutRafRef.current = null;
        if (pinnedRef.current) snapToBottom();
        layoutSettlingRef.current = false;
      });
    } else {
      layoutSettlingRef.current = false;
    }
  }, [snapToBottom]);

  const jumpToLatest = useCallback((): void => {
    cancelJump();
    pinnedRef.current = true;
    setPinned(true);
    const node = scrollerRef.current;
    if (node === null) return;

    jumpingRef.current = true;
    snapToBottom(true);

    // Re-apply across frames until mobile inertia and layout clamping settle at the bottom.
    let settledFrames = 0;
    let attempts = 0;
    const settle = (): void => {
      jumpRafRef.current = null;
      if (!jumpingRef.current) return;
      const current = scrollerRef.current;
      if (current === null) {
        jumpingRef.current = false;
        return;
      }
      attempts += 1;
      if (distanceFromBottom(current) > 2) {
        settledFrames = 0;
        snapToBottom(true);
      } else {
        settledFrames += 1;
      }
      if (settledFrames >= 2 || attempts >= 12) {
        jumpingRef.current = false;
        return;
      }
      jumpRafRef.current = requestAnimationFrame(settle);
    };

    if (typeof requestAnimationFrame === 'function') {
      jumpRafRef.current = requestAnimationFrame(settle);
    } else {
      jumpingRef.current = false;
    }
  }, [cancelJump, snapToBottom]);

  const onScroll = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    const prev = metricsRef.current;
    const prevBox = scrollBoxRef.current;
    const { scrollTop, clientHeight, scrollHeight } = node;
    const distance = scrollHeight - scrollTop - clientHeight;
    metricsRef.current = { scrollTop, clientHeight, scrollHeight };
    scrollBoxRef.current = { clientHeight, scrollHeight };

    if (jumpingRef.current) {
      if (distance > 2) snapToBottom(true);
      return;
    }

    if (layoutSettlingRef.current && pinnedRef.current && scrollTop >= prev.scrollTop - 2) {
      if (distance > 2) snapToBottom();
      return;
    }

    // Shrinking viewport (switching pane/composer height, mobile keyboard) or streaming growth can emit
    // a transient scroll event after ResizeObserver already touched metricsRef; keep pinned.
    const boxShrankOrGrew = clientHeight < prevBox.clientHeight || scrollHeight > prevBox.scrollHeight;
    if (
      pinnedRef.current &&
      distance > PIN_THRESHOLD &&
      scrollTop >= prev.scrollTop - 2 &&
      (clientHeight < prev.clientHeight || scrollHeight > prev.scrollHeight || boxShrankOrGrew)
    ) {
      snapToBottom();
      return;
    }

    const next = distance <= PIN_THRESHOLD;
    pinnedRef.current = next;
    setPinned(next);

    if (scrollTop < 140 && hiddenCount > 0) {
      showEarlier();
    }
  }, [hiddenCount, showEarlier, snapToBottom]);

  // Preserve viewport position when prepending earlier windowed messages; otherwise stay pinned.
  useLayoutEffect(() => {
    const expandBefore = pendingExpandHeightRef.current;
    if (expandBefore !== null) {
      pendingExpandHeightRef.current = null;
      const node = scrollerRef.current;
      if (node !== null) {
        const delta = node.scrollHeight - expandBefore;
        if (delta > 0) node.scrollTop += delta;
        metricsRef.current = {
          scrollTop: node.scrollTop,
          clientHeight: node.clientHeight,
          scrollHeight: node.scrollHeight,
        };
      }
      return;
    }
    void visibleMessages;
    if (pinnedRef.current) snapToBottom();
  }, [snapToBottom, visibleMessages]);

  // Keep pinned when async blocks, pane switches, or viewport/keyboard resizes change transcript height.
  useEffect(() => {
    const inner = innerRef.current;
    const scroller = scrollerRef.current;
    if ((inner === null && scroller === null) || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const node = scrollerRef.current;
      if (node === null) return;
      if (pinnedRef.current) {
        scheduleLayoutSnap();
        return;
      }
      if (distanceFromBottom(node) <= PIN_THRESHOLD) {
        pinnedRef.current = true;
        setPinned(true);
      }
      metricsRef.current = {
        scrollTop: node.scrollTop,
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
      };
    });
    if (inner !== null) observer.observe(inner);
    if (scroller !== null) observer.observe(scroller);
    return () => observer.disconnect();
  }, [scheduleLayoutSnap]);

  // The first paint of a loaded thread should start at the bottom.
  useEffect(() => {
    if (!loading && pinnedRef.current) {
      snapToBottom();
      const node = scrollerRef.current;
      if (node !== null) {
        scrollBoxRef.current = { clientHeight: node.clientHeight, scrollHeight: node.scrollHeight };
      }
    }
  }, [loading, snapToBottom]);

  useEffect(() => {
    const node = scrollerRef.current;
    if (node === null) return cancelUserScroll;
    node.addEventListener('touchmove', cancelUserScroll, { passive: true });
    node.addEventListener('wheel', cancelUserScroll, { passive: true });
    node.addEventListener('mousedown', cancelJump);
    return () => {
      cancelUserScroll();
      node.removeEventListener('touchmove', cancelUserScroll);
      node.removeEventListener('wheel', cancelUserScroll);
      node.removeEventListener('mousedown', cancelJump);
    };
  }, [cancelJump, cancelUserScroll]);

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
          className="mx-auto w-full max-w-[var(--chat-content-max-width)] space-y-6 px-4 pt-6 pb-16 max-compact:px-3"
        >
          {hiddenCount > 0 ? (
            <div className="flex justify-center">
              <Button type="button" variant="outline" size="sm" onClick={showEarlier}>
                {`Show earlier messages (${hiddenCount} older)`}
              </Button>
            </div>
          ) : null}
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
            visibleMessages.map((message) => (
              <MessageRow key={message.id} message={message} resolveAttachmentUrl={resolveAttachmentUrl} />
            ))
          )}
          {busy ? (
            <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
              <CircleNotch
                size={13}
                weight="duotone"
                className="shrink-0 animate-spin text-info"
                aria-hidden="true"
              />
              <span>Working…</span>
            </div>
          ) : null}
        </div>
      </div>
      {pinned ? null : (
        <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-(--z-sticky) flex justify-center">
          <Button
            type="button"
            size="sm"
            variant="outline"
            shape="pill"
            onMouseDown={(event) => {
              // Keep composer focus intact so tapping Jump to latest doesn't trigger keyboard-dismiss churn.
              event.preventDefault();
            }}
            onClick={jumpToLatest}
            className="pointer-events-auto h-8 gap-1.5 bg-background/95 px-3 text-ui-xs shadow-elev-2 backdrop-blur-xs touch-manipulation"
          >
            <ArrowDown size={13} weight="bold" aria-hidden="true" />
            <span>Jump to latest</span>
          </Button>
        </div>
      )}
    </div>
  );
}

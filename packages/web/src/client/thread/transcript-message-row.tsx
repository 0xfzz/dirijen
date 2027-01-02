// biome-ignore-all lint/a11y/noNoninteractiveTabindex: scrollable code and transcript regions are keyboard reachable
import { type Block, findReferenceTokenIndex, type Message } from '@dirijen/web-sdk';
import type { ScopeSnapshot } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  ActionBar,
  AnimatedCollapsibleContent,
  AttachmentStrip,
  Badge,
  Button,
  Collapsible,
  CollapsibleTrigger,
  CopyButton,
  defineSurface,
  IconButton,
  LiveAppear,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowBendUpLeft, CaretRight, DotsThree, Info } from '@phosphor-icons/react';
import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { findSessionMentionTokens, sessionMentionToken } from '../composer/completion-logic.ts';
import { AgentMessageHeader, splitAgentMessage } from '../coordination/agent-message.tsx';
import { coordinationTargetsNotInText } from '../coordination/target-mentions.ts';
import { CoordinationWakeupNotice, parseCoordinationWakeup } from '../coordination/wakeup-notice.tsx';
import { DelegatedFromHeader, DelegationTranscriptRow } from '../delegation/delegation-card.tsx';
import { delegationIdOf } from '../delegation/delegation-selectors.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { useDisplaySession } from '../display/target.tsx';
import { useModelName } from '../hooks/use-model-catalogue.ts';
import { formatUsageSummary } from '../lib/context-usage.ts';
import { loadPromptInComposer } from '../lib/prompt-drafts.ts';
import { BlockView } from '../transcript/block-view.tsx';
import { useChangeExtractorVersion } from '../transcript/use-change-extractors.ts';
import { registerActivityGroupReveal } from './activity-group-reveal.ts';
import { MessageContextStrip } from './transcript/message-context-strip.tsx';
import { useTapToReveal } from './transcript/use-tap-reveal.ts';
import {
  type DiffBlock,
  foldLinkedDiffs,
  isActiveOrFailed,
  segmentBlocks,
  summarizeActivityGroup,
} from './transcript-segments.ts';

const EMPTY_DIFFS_MAP = new Map<string, DiffBlock[]>();

/** What a plugin action sees: the message it was clicked on (`targetId`) and its role. */
function messageActionScope(message: Message): ScopeSnapshot {
  return {
    surface: 'transcript.message',
    sessionId: message.sessionId,
    targetId: message.id,
    meta: { messageId: message.id, role: message.role },
  };
}
const ACTIVITY_WINDOW_SIZE = 40;
/** Phone step rows load on demand; desktop never fetches this chunk. */
const ToolStepGroup = lazy(() => import('./transcript/tool-step-group.tsx'));

function ActivityGroup({
  blocks,
  diffsByToolId,
  startedAt,
  sessionId,
  live = true,
  lastBlockStreaming = false,
  autoOpenFailed = true,
  appearKey,
}: {
  blocks: readonly Block[];
  diffsByToolId: ReadonlyMap<string, readonly DiffBlock[]>;
  /** The carrying message's timestamp, for ageing its running tasks. */
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  lastBlockStreaming?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  // The summary counts changed files, which plugins can teach the transcript to see.
  useChangeExtractorVersion();
  const summary = summarizeActivityGroup(blocks);
  const { failedCount: failed, running, unsettled, thinkingCount, toolCount } = summary;
  const hasAttention = running || unsettled || (failed > 0 && autoOpenFailed);
  const taskIds = blocks.flatMap((block) => (block.type === 'task' ? [block.taskId] : []));
  const [open, setOpen] = useState(hasAttention);
  const [showThoughts, setShowThoughts] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(ACTIVITY_WINDOW_SIZE);

  useEffect(() => {
    if (hasAttention) setOpen(true);
  }, [hasAttention]);

  const taskIdsKey = taskIds.join(' ');
  // biome-ignore lint/correctness/useExhaustiveDependencies: taskIdsKey captures the task id list contents
  useEffect(() => {
    if (taskIds.length === 0) return;
    return registerActivityGroupReveal({
      taskIds,
      open: () => setOpen(true),
    });
  }, [taskIdsKey]);

  const canFilterThoughts = thinkingCount >= 3 && toolCount > 0;
  const filteredBlocks =
    open && canFilterThoughts && !showThoughts ? blocks.filter((b) => b.type !== 'thinking') : blocks;
  // One failed/active child must never hide behind "Show more": extend the
  // rendered window through the furthest relevant block.
  const furthestRelevant = filteredBlocks.reduce(
    (furthest, block, index) => (isActiveOrFailed(block) ? Math.max(furthest, index) : furthest),
    -1,
  );
  const effectiveLimit = Math.max(visibleLimit, furthestRelevant + 1);
  const renderedBlocks = open ? filteredBlocks.slice(0, effectiveLimit) : [];
  const remainingCount = open ? Math.max(0, filteredBlocks.length - effectiveLimit) : 0;
  // Only work still under way earns a card. A failure is marked by its badge, on the
  // same quiet line as every other settled group.
  const inFlight = running || unsettled;
  const touchOrCompact = useTouchOrCompact();
  const activityChevron = running ? (
    <Spinner size={13} tone="info" className="shrink-0" />
  ) : (
    <CaretRight
      size={12}
      className="shrink-0 text-muted-foreground opacity-60 transition-transform group-data-[state=open]/trig:rotate-90 touch-or-compact:opacity-60"
      aria-hidden="true"
    />
  );

  // Touch shows a settled run of tool calls as its own full-width step rows, with no group summary.
  if (touchOrCompact && !inFlight && taskIds.length === 0 && blocks.every((b) => b.type === 'tool_call')) {
    return (
      <Suspense fallback={null}>
        <ToolStepGroup
          blocks={blocks}
          diffsByToolId={diffsByToolId}
          startedAt={startedAt}
          sessionId={sessionId}
          live={live}
          autoOpenFailed={autoOpenFailed}
          appearKeyPrefix={appearKey}
        />
      </Suspense>
    );
  }

  return (
    <LiveAppear live={live} appearKey={appearKey} className="min-w-0">
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        data-block="activity_group"
        data-task-ids={taskIds.length > 0 ? taskIds.join(' ') : undefined}
        data-status={running ? 'running' : failed > 0 ? 'failed' : unsettled ? 'unsettled' : 'settled'}
        className={cn(
          'overflow-hidden transition-colors',
          inFlight ? 'rounded-xl border border-border bg-card' : 'min-w-0',
        )}
      >
        <CollapsibleTrigger
          className={cn(
            'group/trig flex w-full items-center gap-2 text-left transition-colors',
            inFlight
              ? 'px-3 py-2 hover:bg-accent/40'
              : 'rounded-md px-1 py-1 text-muted-foreground hover:bg-muted/35 hover:text-foreground',
          )}
        >
          {inFlight ? activityChevron : null}
          <span
            className={cn(
              'min-w-0 truncate text-ui-sm',
              inFlight ? 'flex-1 font-medium text-foreground' : 'font-normal',
              running && 'ui-text-shimmer',
            )}
          >
            {summary.label}
          </span>
          {/* Settled summaries read "label ›": the chevron trails the text, as in the design. */}
          {inFlight ? null : activityChevron}
          {failed > 0 ? (
            <Badge variant="destructive-subtle" size="sm">
              {failed} failed
            </Badge>
          ) : null}
        </CollapsibleTrigger>
        <AnimatedCollapsibleContent>
          <div
            className={cn(
              inFlight
                ? 'space-y-1.5 border-t border-border-subtle p-2'
                : 'mt-1 ml-2 space-y-1 border-l border-border py-0.5 pl-3',
            )}
          >
            {canFilterThoughts ? (
              <div className="flex items-center justify-between pb-1 text-ui-xs text-subtle-foreground">
                <span>
                  {showThoughts ? `Showing ${thinkingCount} thoughts` : `${thinkingCount} thoughts hidden`}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setShowThoughts((prev) => !prev)}
                  className="h-6 rounded px-1.5 py-0.5 text-ui-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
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
                sessionId={sessionId}
                live={live}
                activeStreaming={lastBlockStreaming && block === blocks.at(-1)}
                autoOpenFailed={autoOpenFailed}
                appearKey={appearKey !== undefined ? `${appearKey}:blk:${offset}` : undefined}
              />
            ))}
            {remainingCount > 0 ? (
              <div className="flex items-center gap-2 pt-1 text-ui-xs">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() =>
                    setVisibleLimit((prev) =>
                      Math.max(prev + ACTIVITY_WINDOW_SIZE, effectiveLimit + ACTIVITY_WINDOW_SIZE),
                    )
                  }
                  className="h-6 rounded px-1.5 py-0.5 text-ui-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                >
                  Show {Math.min(remainingCount, ACTIVITY_WINDOW_SIZE)} more ({remainingCount} remaining)
                </Button>
                {remainingCount > ACTIVITY_WINDOW_SIZE ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setVisibleLimit(filteredBlocks.length)}
                    className="h-6 rounded px-1.5 py-0.5 text-ui-xs text-subtle-foreground hover:bg-muted/50 hover:text-foreground"
                  >
                    Show all
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </AnimatedCollapsibleContent>
      </Collapsible>
    </LiveAppear>
  );
}

function messagePlainText(message: Message): string {
  return message.blocks
    .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n')
    .trim();
}

const MessageRowSurface = defineSurface('transcript.messageRow', MessageRowView);

/** A delegated task sits in the message list as its own row, drawn by its card. */
export const MessageRow = memo(defineSurface('transcript.row', TranscriptRowView));

function TranscriptRowView(props: Parameters<typeof MessageRowView>[0]) {
  const delegationId = delegationIdOf(props.message);
  if (delegationId !== null) return <DelegationTranscriptRow delegationId={delegationId} />;
  return <MessageRowSurface {...props} />;
}

function MessageRowView({
  message: stored,
  resolveAttachmentUrl,
  live = true,
  streaming = false,
  autoOpenFailed = true,
}: {
  message: Message;
  resolveAttachmentUrl?: ((url: string) => string) | undefined;
  live?: boolean | undefined;
  streaming?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
}) {
  const agentMessage = splitAgentMessage(stored);
  const message = agentMessage?.message ?? stored;
  const cleanModel = useModelName(useDisplaySession()?.adapterId, message.model);
  const touchOrCompact = useTouchOrCompact();
  // Touch folds the action rows behind a visible "⋯"; a tap on the message opens them too.
  const [actionsRevealed, setActionsRevealed] = useState(false);
  const actionsHidden = touchOrCompact && !actionsRevealed;
  const rowRef = useRef<HTMLDivElement>(null);
  const toggleActionsRevealed = useCallback(() => setActionsRevealed((prev) => !prev), []);
  useTapToReveal(rowRef, touchOrCompact, toggleActionsRevealed);
  const isUser = message.role === 'user';
  const isSubagent = message.agentId !== undefined;

  const attachments = message.attachments ?? [];
  const hasAttachments = attachments.length > 0;
  const sessionMentions = message.sessionMentions ?? [];
  const hasSessionMentions = sessionMentions.length > 0;
  const promptReferences = message.promptReferences ?? [];
  const hasPromptReferences = promptReferences.length > 0;
  const coordinationTargets = message.coordinationTargets ?? [];
  const hasCoordinationTargets = coordinationTargets.length > 0;
  const hideSyntheticBody =
    isUser &&
    (hasAttachments || hasSessionMentions || hasPromptReferences || hasCoordinationTargets) &&
    message.syntheticText === true;

  const plainText = messagePlainText(message);
  const coordinationWakeup =
    isUser && !hasAttachments && !hasSessionMentions && !hasPromptReferences && !hasCoordinationTargets
      ? parseCoordinationWakeup(plainText)
      : null;
  const inlineSessionTokens = isUser && !hideSyntheticBody ? findSessionMentionTokens(plainText) : [];
  const nonInlineSessionMentions =
    inlineSessionTokens.length === 0
      ? sessionMentions
      : sessionMentions.filter(
          (m) =>
            !inlineSessionTokens.some(
              (tok) => tok.sessionId === m.sessionId || tok.raw === sessionMentionToken(m.title),
            ),
        );
  const nonInlinePromptReferences =
    !isUser || hideSyntheticBody
      ? promptReferences
      : promptReferences.filter((ref) => {
          const tok = ref.token ?? `@${ref.name}`;
          return tok === '' || findReferenceTokenIndex(plainText, tok) < 0;
        });
  const nonInlineCoordinationTargets = coordinationTargetsNotInText(
    plainText,
    coordinationTargets,
    hideSyntheticBody,
  );
  const showStripMentions =
    isUser &&
    (nonInlineSessionMentions.length > 0 ||
      nonInlinePromptReferences.length > 0 ||
      nonInlineCoordinationTargets.length > 0);
  const trailingBlock = message.blocks.at(-1);
  const trailingUsage =
    !isUser && trailingBlock !== undefined && trailingBlock.type === 'usage' ? trailingBlock : null;
  const rawDisplayBlocks = trailingUsage === null ? message.blocks : message.blocks.slice(0, -1);
  const { blocks: displayBlocks, diffsByToolId } = isUser
    ? { blocks: rawDisplayBlocks, diffsByToolId: EMPTY_DIFFS_MAP }
    : foldLinkedDiffs(rawDisplayBlocks);
  const segments = isUser ? null : segmentBlocks(displayBlocks);
  const lastDisplayBlockIndex = displayBlocks.length - 1;
  const usageSummary = trailingUsage === null ? '' : formatUsageSummary(trailingUsage);
  const usageText = usageSummary === '' ? null : usageSummary;
  const timeText = message.at > 0 ? formatRelativeTime(message.at) : '';
  const detailsTooltip = [cleanModel, usageText].filter(Boolean).join(' · ');

  // The list spaces rows with space-y-6 (margin-bottom on each row); a user row overrides it to
  // 16px. Its desktop footer floats below the bubble, so pb-3 makes room for it. Use padding, not
  // margin: the virtualizer assumes a 16px margin (USER_ROW_GAP_PX) and measures padding.
  return (
    <div
      data-message-id={message.id}
      data-role={message.role}
      data-agent-id={message.agentId ?? undefined}
      ref={rowRef}
      className={
        isUser && coordinationWakeup === null
          ? 'group mb-4 flex min-w-0 justify-end pb-3 touch-or-compact:pb-0'
          : 'group flex min-w-0 justify-start'
      }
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
          coordinationWakeup !== null ? (
            <div className="w-full min-w-0">
              <CoordinationWakeupNotice messageId={message.id} wakeup={coordinationWakeup} at={message.at} />
            </div>
          ) : (
            <div
              className={[
                'min-w-0',
                isUser
                  ? 'relative flex max-w-[92%] @[420px]/thread:max-w-[85%] touch-or-compact:max-w-none touch-or-compact:pl-14 flex-col items-end gap-2'
                  : 'w-full',
                isSubagent ? 'border-l border-border pl-3' : '',
              ].join(' ')}
            >
              {isSubagent ? (
                <div className="mb-1 flex items-center gap-1.5 text-ui-xs text-muted-foreground">
                  <Badge variant="outline">Agent</Badge>
                  <span className="truncate type-identifier">{message.agentId}</span>
                </div>
              ) : null}

              {isUser ? <DelegatedFromHeader message={message} /> : null}
              {agentMessage !== null ? (
                <AgentMessageHeader from={agentMessage.from} sessionId={message.sessionId} />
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

              {hideSyntheticBody && !showStripMentions ? null : isUser ? (
                <LiveAppear live={live} appearKey={`msg:${message.id}`} className="min-w-0 max-w-full">
                  <div className="min-w-0 max-w-full space-y-2 rounded-2xl touch-or-compact:rounded-br-lg bg-bubble-user px-4 py-3 text-secondary-foreground shadow-elev-1">
                    {showStripMentions ? (
                      <MessageContextStrip
                        sessionId={message.sessionId}
                        sessionMentions={nonInlineSessionMentions}
                        promptReferences={nonInlinePromptReferences}
                        coordinationTargets={nonInlineCoordinationTargets}
                        resolveAttachmentUrl={resolveAttachmentUrl}
                      />
                    ) : null}
                    {hideSyntheticBody ? null : message.blocks.length === 0 ? (
                      <div className="type-body-secondary text-muted-foreground">(empty message)</div>
                    ) : (
                      message.blocks.map((block, index) => (
                        <BlockView
                          // biome-ignore lint/suspicious/noArrayIndexKey: block position inside message is identity
                          key={index}
                          block={block}
                          plain
                          startedAt={message.at}
                          sessionId={message.sessionId}
                          sessionMentions={message.sessionMentions}
                          promptReferences={message.promptReferences}
                          coordinationTargets={message.coordinationTargets}
                        />
                      ))
                    )}
                  </div>
                </LiveAppear>
              ) : (
                <div className="min-w-0 max-w-full space-y-2.5">
                  {message.blocks.length === 0 ? (
                    <div className="type-body-secondary text-muted-foreground">(empty message)</div>
                  ) : (
                    (segments ?? []).map((seg) =>
                      seg.kind === 'activity_group' ? (
                        <ActivityGroup
                          key={`grp-${seg.startIndex}`}
                          blocks={seg.blocks}
                          diffsByToolId={diffsByToolId}
                          startedAt={message.at}
                          sessionId={message.sessionId}
                          live={live}
                          lastBlockStreaming={
                            streaming && seg.startIndex + seg.blocks.length - 1 === lastDisplayBlockIndex
                          }
                          autoOpenFailed={autoOpenFailed}
                          appearKey={`${message.id}:grp:${seg.startIndex}`}
                        />
                      ) : (
                        <BlockView
                          key={`blk-${seg.startIndex}`}
                          block={seg.block}
                          linkedDiffs={
                            seg.block.type === 'tool_call' ? diffsByToolId.get(seg.block.id) : undefined
                          }
                          startedAt={message.at}
                          sessionId={message.sessionId}
                          live={live}
                          activeStreaming={streaming && seg.startIndex === lastDisplayBlockIndex}
                          autoOpenFailed={autoOpenFailed}
                          appearKey={`${message.id}:blk:${seg.startIndex}`}
                        />
                      ),
                    )
                  )}
                </div>
              )}

              {/* The folded state only: once open, the action row takes its place. */}
              {actionsHidden && (isUser ? !hideSyntheticBody && plainText !== '' : plainText !== '') ? (
                <IconButton
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  responsiveTouch
                  label="Message actions"
                  aria-expanded={false}
                  onClick={toggleActionsRevealed}
                  data-ui="message-actions-toggle"
                  className={cn('-my-2 text-muted-foreground', isUser ? '-mr-3.5' : '-ml-3.5')}
                >
                  <DotsThree size={16} aria-hidden="true" />
                </IconButton>
              ) : null}

              {!isUser && plainText !== '' ? (
                <div
                  className={cn(
                    'mt-1 flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground',
                    actionsHidden && 'hidden',
                  )}
                >
                  {plainText !== '' ? (
                    <CopyButton
                      text={plainText}
                      label="Copy message"
                      iconSize={12}
                      className="h-6 px-1.5 text-subtle-foreground touch-or-compact:size-11"
                    />
                  ) : null}
                  <ActionBar
                    location="transcript.message.actions"
                    scope={messageActionScope(message)}
                    size="icon-sm"
                  />
                  {cleanModel !== null ? <span>{cleanModel}</span> : null}
                  {timeText !== '' ? <span>{timeText}</span> : null}
                  {detailsTooltip !== '' ? (
                    touchOrCompact ? (
                      <Popover>
                        <PopoverTrigger
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Turn usage metrics"
                          className="size-6 text-subtle-foreground touch-or-compact:size-11 hover:text-foreground"
                        >
                          <Info size={12} aria-hidden="true" />
                        </PopoverTrigger>
                        <PopoverContent side="top" className="w-auto max-w-xs px-2.5 py-1.5 text-ui-xs">
                          {detailsTooltip}
                        </PopoverContent>
                      </Popover>
                    ) : (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Turn usage metrics"
                            className="size-6 text-subtle-foreground hover:text-foreground"
                          >
                            <Info size={12} aria-hidden="true" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{detailsTooltip}</TooltipContent>
                      </Tooltip>
                    )
                  ) : null}
                </div>
              ) : isUser && (timeText !== '' || (plainText !== '' && !hideSyntheticBody)) ? (
                // Desktop: floats in the gap under the bubble so hidden actions take no layout space.
                // Touch has no hover, so the row stays in flow and is always visible.
                <div
                  className={cn(
                    // w-max: a short bubble such as "hi" must not squeeze the footer into wrapping.
                    'absolute top-full right-0 mt-0.5 flex w-max items-center justify-end gap-2 text-ui-xs text-muted-foreground pointer-events-auto touch-or-compact:static touch-or-compact:mt-1 touch-or-compact:w-auto touch-or-compact:flex-wrap',
                    actionsHidden && 'hidden',
                  )}
                >
                  {plainText !== '' && !hideSyntheticBody ? (
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      label="Reuse prompt in composer"
                      onClick={() => loadPromptInComposer(plainText)}
                      className="size-6 text-subtle-foreground touch-or-compact:size-11 hover:text-foreground"
                    >
                      <ArrowBendUpLeft size={12} aria-hidden="true" />
                    </IconButton>
                  ) : null}
                  <ActionBar
                    location="transcript.message.actions"
                    scope={messageActionScope(message)}
                    size="icon-sm"
                  />
                  {timeText !== '' ? <span>{timeText}</span> : null}
                </div>
              ) : null}
            </div>
          )
        }
      />
    </div>
  );
}

// biome-ignore-all lint/a11y/noNoninteractiveTabindex: scrollable code and transcript regions are keyboard reachable
import {
  type Block,
  findReferenceTokenIndex,
  type Message,
  type MessagePromptReference,
  type MessageSessionMention,
} from '@dirijen/web-sdk';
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
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowBendUpLeft, CaretRight, ChatCircle, CircleNotch, Info } from '@phosphor-icons/react';
import { memo, useEffect, useState } from 'react';
import { findSessionMentionTokens, sessionMentionToken } from '../composer/completion-logic.ts';
import {
  GenericPromptReferencePreview,
  promptReferenceFromMessageReference,
  referenceChipLabel,
  renderPromptReferenceNode,
  renderReferenceIcon,
  usePromptReferencePresentations,
} from '../composer/reference-presentations.tsx';
import { CoordinationStoryStripConnected } from '../coordination/lifecycle/crew-story-strip.tsx';
import { useCrewPreferences } from '../coordination/lifecycle/preferences.ts';
import { CoordinationTargetChips } from '../coordination/message-target-chips.tsx';
import { parseCoordinationWakeup } from '../coordination/wakeup-notice.tsx';
import { DisplayTarget } from '../display/adapter.tsx';
import { formatUsageSummary } from '../lib/context-usage.ts';
import { displayModelName } from '../lib/live-values.ts';
import { loadPromptInComposer } from '../lib/prompt-drafts.ts';
import { splitRawLines } from '../lib/text-lines.ts';
import { navigate } from '../router/use-route.ts';
import { BlockView } from '../transcript/block-view.tsx';
import { registerActivityGroupReveal } from './activity-group-reveal.ts';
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

function ActivityGroup({
  blocks,
  diffsByToolId,
  startedAt,
  sessionId,
  live = true,
  autoOpenFailed = true,
}: {
  blocks: readonly Block[];
  diffsByToolId: ReadonlyMap<string, readonly DiffBlock[]>;
  /** The carrying message's timestamp, for ageing its running tasks. */
  startedAt?: number | undefined;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
}) {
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
  const activeGroup = running || unsettled || failed > 0;

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-block="activity_group"
      data-task-ids={taskIds.length > 0 ? taskIds.join(' ') : undefined}
      data-status={activeGroup ? (running ? 'running' : failed > 0 ? 'failed' : 'unsettled') : 'settled'}
      className={cn(
        'overflow-hidden transition-colors',
        activeGroup ? 'rounded-xl border border-border bg-card' : 'min-w-0',
      )}
    >
      <CollapsibleTrigger
        className={cn(
          'group/trig flex w-full items-center gap-2 text-left transition-colors',
          activeGroup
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
            activeGroup ? 'font-medium text-foreground' : 'font-normal',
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
      <AnimatedCollapsibleContent>
        <div
          className={cn(
            activeGroup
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
                className="h-auto rounded px-1.5 py-0.5 text-ui-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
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
              autoOpenFailed={autoOpenFailed}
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
                className="h-auto rounded px-1.5 py-0.5 text-ui-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              >
                Show {Math.min(remainingCount, ACTIVITY_WINDOW_SIZE)} more ({remainingCount} remaining)
              </Button>
              {remainingCount > ACTIVITY_WINDOW_SIZE ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setVisibleLimit(filteredBlocks.length)}
                  className="h-auto rounded px-1.5 py-0.5 text-ui-xs text-subtle-foreground hover:bg-muted/50 hover:text-foreground"
                >
                  Show all
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </AnimatedCollapsibleContent>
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

function TranscriptPromptReferenceChip({
  reference: rawReference,
  resolveUrl,
}: {
  readonly reference: MessagePromptReference;
  readonly resolveUrl?: ((url: string) => string) | undefined;
}) {
  const presentations = usePromptReferencePresentations();
  const reference = promptReferenceFromMessageReference(rawReference);
  const presentation = presentations.get(reference.kind);
  const spec = presentation?.spec;
  const snippetLines =
    reference.snippet !== undefined && reference.snippet !== '' ? splitRawLines(reference.snippet).length : 0;
  const renderContext = { reference, layout: 'bar' as const, resolveUrl };
  const preview =
    spec?.renderPreview !== undefined
      ? renderPromptReferenceNode(presentation, spec.renderPreview({ reference, resolveUrl }))
      : null;
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        variant="outline"
        size="xs"
        data-ui="message-prompt-reference"
        data-reference-kind={reference.kind}
        title={reference.detail}
        className="h-auto min-h-7 max-w-full gap-1.5 rounded-lg border-border bg-card px-2.5 py-1 text-ui-xs font-normal whitespace-normal text-foreground shadow-elev-1 hover:bg-muted/60 touch-or-compact:min-h-9"
      >
        {spec?.renderChipContent !== undefined ? (
          renderPromptReferenceNode(presentation, spec.renderChipContent(renderContext))
        ) : (
          <>
            {renderReferenceIcon(presentation, renderContext)}
            <span
              className={cn(
                'min-w-0 max-w-full truncate font-medium text-foreground',
                spec?.sans === true ? 'type-control-compact' : 'type-identifier',
              )}
            >
              {referenceChipLabel(spec, reference)}
            </span>
            {reference.context !== undefined && reference.context !== '' ? (
              <Badge variant="outline" size="sm" className="shrink-0 text-ui-xs" mono>
                {reference.context}
              </Badge>
            ) : snippetLines > 1 ? (
              <Badge variant="secondary" size="sm" className="shrink-0 text-ui-xs" mono>
                {snippetLines}L
              </Badge>
            ) : null}
          </>
        )}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-104 popover-max-w p-3">
        {preview ?? <GenericPromptReferencePreview reference={reference} presentation={presentation} />}
      </PopoverContent>
    </Popover>
  );
}

function PromptReferencesStrip({
  references,
  resolveUrl,
}: {
  references: readonly MessagePromptReference[];
  resolveUrl?: ((url: string) => string) | undefined;
}) {
  return (
    <div
      data-ui="message-prompt-references"
      className="flex max-w-full flex-wrap items-center justify-start gap-1.5"
    >
      {references.map((ref) => (
        <TranscriptPromptReferenceChip key={ref.id} reference={ref} resolveUrl={resolveUrl} />
      ))}
    </div>
  );
}

function SessionMentionsStrip({ mentions }: { mentions: readonly MessageSessionMention[] }) {
  return (
    <div
      data-ui="message-session-mentions"
      className="flex max-w-full flex-wrap items-center justify-start gap-1.5"
    >
      {mentions.map((mention) => (
        <Button
          key={mention.sessionId}
          type="button"
          variant="outline"
          size="xs"
          data-ui="message-session-mention"
          data-session-id={mention.sessionId}
          title={`Open session ${mention.title} (${mention.sessionId})`}
          onClick={() => navigate({ kind: 'session', sessionId: mention.sessionId })}
          className="h-auto min-h-7 max-w-full gap-1.5 rounded-lg border-border bg-card px-2.5 py-1 text-ui-xs font-normal whitespace-normal text-foreground shadow-elev-1 hover:bg-muted/60 touch-or-compact:min-h-9"
        >
          <ChatCircle size={13} className="shrink-0 text-info" aria-hidden="true" />
          <span className="min-w-0 max-w-full truncate font-medium text-foreground">{mention.title}</span>
          {mention.adapterId ? (
            <Badge variant="outline" size="sm" className="shrink-0 text-ui-xs" mono>
              {mention.adapterId}
            </Badge>
          ) : null}
        </Button>
      ))}
    </div>
  );
}

export const MessageRow = memo(function MessageRow({
  message,
  resolveAttachmentUrl,
  live = true,
  autoOpenFailed = true,
}: {
  message: Message;
  resolveAttachmentUrl?: ((url: string) => string) | undefined;
  live?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
}) {
  const touchOrCompact = useTouchOrCompact();
  const crewPreferences = useCrewPreferences();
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
  if (coordinationWakeup !== null && crewPreferences.storyStrip === 'hidden') return null;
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
  const showStripMentions =
    isUser &&
    (nonInlineSessionMentions.length > 0 || nonInlinePromptReferences.length > 0 || hasCoordinationTargets);
  const trailingBlock = message.blocks.at(-1);
  const trailingUsage =
    !isUser && trailingBlock !== undefined && trailingBlock.type === 'usage' ? trailingBlock : null;
  const rawDisplayBlocks = trailingUsage === null ? message.blocks : message.blocks.slice(0, -1);
  const { blocks: displayBlocks, diffsByToolId } = isUser
    ? { blocks: rawDisplayBlocks, diffsByToolId: EMPTY_DIFFS_MAP }
    : foldLinkedDiffs(rawDisplayBlocks);
  const segments = isUser ? null : segmentBlocks(displayBlocks);
  const usageSummary = trailingUsage === null ? '' : formatUsageSummary(trailingUsage);
  const usageText = usageSummary === '' ? null : usageSummary;
  const timeText = message.at > 0 ? formatRelativeTime(message.at) : '';
  const cleanModel = message.model !== undefined ? displayModelName(message.model) : null;
  const detailsTooltip = [cleanModel, usageText].filter(Boolean).join(' · ');

  return (
    <div
      data-message-id={message.id}
      data-role={message.role}
      data-agent-id={message.agentId ?? undefined}
      className={
        isUser && coordinationWakeup === null
          ? 'group flex min-w-0 justify-end'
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
              <CoordinationStoryStripConnected
                messageId={message.id}
                wakeup={coordinationWakeup}
                at={message.at}
                sessionId={message.sessionId}
              />
            </div>
          ) : (
            <div
              className={[
                'min-w-0',
                isUser ? 'flex max-w-[92%] @[420px]/thread:max-w-[85%] flex-col items-end gap-2' : 'w-full',
                isSubagent ? 'border-l border-border pl-3' : '',
              ].join(' ')}
            >
              {isSubagent ? (
                <div className="mb-1 flex items-center gap-1.5 text-ui-xs text-muted-foreground">
                  <Badge variant="outline">Agent</Badge>
                  <span className="truncate type-identifier">{message.agentId}</span>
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

              {hideSyntheticBody && !showStripMentions ? null : (
                <div
                  className={
                    isUser
                      ? 'min-w-0 max-w-full space-y-2 rounded-2xl bg-secondary px-4 py-2.5 text-secondary-foreground shadow-elev-1'
                      : 'min-w-0 max-w-full space-y-2.5'
                  }
                >
                  {showStripMentions ? (
                    <div
                      data-ui="message-context-strip"
                      className="flex max-w-full flex-wrap items-center justify-start gap-1.5"
                    >
                      {nonInlineSessionMentions.length > 0 ? (
                        <SessionMentionsStrip mentions={nonInlineSessionMentions} />
                      ) : null}
                      {nonInlinePromptReferences.length > 0 ? (
                        <PromptReferencesStrip
                          references={nonInlinePromptReferences}
                          resolveUrl={resolveAttachmentUrl}
                        />
                      ) : null}
                      {hasCoordinationTargets ? (
                        <CoordinationTargetChips
                          sessionId={message.sessionId}
                          targets={coordinationTargets}
                        />
                      ) : null}
                    </div>
                  ) : null}
                  {hideSyntheticBody ? null : message.blocks.length === 0 ? (
                    <div className="text-ui-sm text-muted-foreground">(empty message)</div>
                  ) : isUser || segments === null ? (
                    message.blocks.map((block, index) => (
                      <BlockView
                        // biome-ignore lint/suspicious/noArrayIndexKey: block position inside message is identity
                        key={index}
                        block={block}
                        plain
                        startedAt={message.at}
                        sessionId={message.sessionId}
                        sessionMentions={hasSessionMentions ? sessionMentions : undefined}
                        promptReferences={hasPromptReferences ? promptReferences : undefined}
                      />
                    ))
                  ) : (
                    segments.map((seg) =>
                      seg.kind === 'activity_group' ? (
                        <ActivityGroup
                          key={`grp-${seg.startIndex}`}
                          blocks={seg.blocks}
                          diffsByToolId={diffsByToolId}
                          startedAt={message.at}
                          sessionId={message.sessionId}
                          live={live}
                          autoOpenFailed={autoOpenFailed}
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
                          autoOpenFailed={autoOpenFailed}
                        />
                      ),
                    )
                  )}
                </div>
              )}

              {!isUser && plainText !== '' ? (
                <div className="mt-1 flex flex-wrap items-center gap-2 text-ui-xs text-subtle-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover:opacity-100 focus-within:opacity-100">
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
                <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-ui-xs text-subtle-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover:opacity-100 focus-within:opacity-100">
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
});

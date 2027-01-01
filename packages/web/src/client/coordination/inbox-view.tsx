/**
 * Inbox tab: pending questions/escalations that need a human, plus resolved
 * and all-messages history with kind filters.
 */

import { channelSlug, isChannelAddress } from '@dirijen/web-sdk';
import type { CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  EmptyState,
  Input,
  SearchInput,
  Select,
  SelectItem,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  ChatCircleDots,
  Hash,
  PaperPlaneRight,
  Plus,
  Tray,
  WarningCircle,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { coordinationErrorCopy } from '../lib/coordination-target-errors.ts';
import { buildParticipantIndex } from './activity-model.ts';
import { DEFAULT_COORD_CHANNEL_SLUG } from './constants.ts';
import { CoordMessageCard } from './message-card.tsx';
import { COORD_UPDATE_MESSAGE_KINDS } from './registry-core.ts';
import { isPendingMessage, pendingMessages, selectChannels } from './selectors.ts';
import { AgentsTabEmptyState } from './tab-empty-state.tsx';

type HistoryFilter = 'all' | 'questions' | 'escalations' | 'updates' | 'channels';

export function InboxView({
  messages,
  participants,
  onReply,
  onSendChannel,
  onOpenAgent,
  onOpenChat,
}: {
  readonly messages: readonly CoordMessageDto[];
  readonly participants: readonly CoordParticipantDto[];
  readonly onReply: (
    messageId: string,
    payload: { readonly answer?: string; readonly option?: string; readonly detail?: string },
  ) => Promise<void>;
  readonly onSendChannel?: ((slug: string, body: string) => Promise<void>) | undefined;
  readonly onOpenAgent?: ((participant: CoordParticipantDto) => void) | undefined;
  readonly onOpenChat?: ((sessionId: string) => void) | undefined;
}) {
  const [historyOpen, setHistoryOpen] = useState(
    () => messages.length > 0 && !messages.some(isPendingMessage),
  );
  const [historyTouched, setHistoryTouched] = useState(false);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [activeChannelSlug, setActiveChannelSlug] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [channelTarget, setChannelTarget] = useState(DEFAULT_COORD_CHANNEL_SLUG);
  const [channelDraft, setChannelDraft] = useState('');
  const [channelComposerOpen, setChannelComposerOpen] = useState(false);
  const [sendingChannel, setSendingChannel] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);

  const byAddress = useMemo(() => buildParticipantIndex(participants).byAddress, [participants]);
  const channels = useMemo(() => selectChannels(messages), [messages]);
  const pending = useMemo(() => pendingMessages(messages), [messages]);
  useEffect(() => {
    if (historyTouched) return;
    if (pending.length === 0 && messages.length > 0) setHistoryOpen(true);
  }, [historyTouched, messages.length, pending.length]);
  const resolvedHistory = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return messages
      .filter((message) => !pending.some((entry) => entry.id === message.id))
      .filter((message) => {
        if (activeChannelSlug !== null) {
          return isChannelAddress(message.to) && channelSlug(message.to) === activeChannelSlug;
        }
        if (filter === 'channels') return isChannelAddress(message.to);
        if (filter === 'questions') return message.kind === 'question';
        if (filter === 'escalations') return message.kind === 'escalation';
        if (filter === 'updates') {
          return COORD_UPDATE_MESSAGE_KINDS.includes(message.kind);
        }
        return true;
      })
      .filter((message) => {
        if (normalizedQuery === '') return true;
        return (
          message.body.toLowerCase().includes(normalizedQuery) ||
          message.to.toLowerCase().includes(normalizedQuery) ||
          (message.answer ?? '').toLowerCase().includes(normalizedQuery)
        );
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [activeChannelSlug, filter, messages, pending, query]);

  const effectiveRoomSlug = activeChannelSlug ?? (channelTarget.trim() || DEFAULT_COORD_CHANNEL_SLUG);

  const submitChannelPost = async (): Promise<void> => {
    if (onSendChannel === undefined || channelDraft.trim() === '') return;
    setSendingChannel(true);
    setChannelError(null);
    try {
      await onSendChannel(effectiveRoomSlug, channelDraft.trim());
      setChannelDraft('');
    } catch (caught) {
      setChannelError(coordinationErrorCopy(caught).message);
    } finally {
      setSendingChannel(false);
    }
  };

  // With nothing sent yet there is no channel strip or history worth drawing.
  if (messages.length === 0 && !channelComposerOpen) {
    return (
      <div data-ui="coordination-inbox" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <AgentsTabEmptyState
          dataUi="coordination-inbox-empty"
          icon={<Tray size={18} aria-hidden="true" />}
          title="No questions waiting"
          hint="Questions and approval requests from agents show up here."
          action={
            onSendChannel === undefined ? undefined : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                responsiveTouch
                data-ui="coordination-channel-composer-toggle"
                onClick={() => setChannelComposerOpen(true)}
              >
                <Plus size={12} aria-hidden="true" />
                <span>New post</span>
              </Button>
            )
          }
        />
      </div>
    );
  }

  return (
    <div data-ui="coordination-inbox" className="min-h-0 flex-1 overflow-y-auto p-3">
      <div className="space-y-2">
        {pending.length === 0 ? (
          <p className="m-0 flex items-center gap-1.5 px-1 type-caption text-muted-foreground">
            <Tray size={14} aria-hidden="true" />
            <span>No questions waiting</span>
          </p>
        ) : (
          <div className="space-y-2">
            {pending.map((message) => (
              <CoordMessageCard
                key={message.id}
                message={message}
                byAddress={byAddress}
                onReply={onReply}
                onOpenAgent={onOpenAgent}
                onOpenChat={onOpenChat}
                highlightPending
              />
            ))}
          </div>
        )}
      </div>

      {channels.length > 0 || onSendChannel !== undefined ? (
        <div className="mt-4 space-y-2" data-ui="coordination-channels-strip">
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 text-ui-xs font-medium text-muted-foreground">
              {channels.length > 0 ? 'Shared channels' : 'Channels'}
            </h3>
            <div className="flex items-center gap-1.5">
              {channels.length > 0 ? (
                <Badge
                  variant="outline"
                  size="sm"
                >{`${channels.length} room${channels.length === 1 ? '' : 's'}`}</Badge>
              ) : null}
              {onSendChannel !== undefined ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  data-ui="coordination-channel-composer-toggle"
                  aria-expanded={channelComposerOpen}
                  className="h-6 px-1.5 text-ui-xs touch-or-compact:min-h-11"
                  onClick={() => setChannelComposerOpen((prev) => !prev)}
                >
                  <Plus size={11} aria-hidden="true" />
                  <span>{channelComposerOpen ? 'Close' : 'New post'}</span>
                </Button>
              ) : null}
            </div>
          </div>
          {channels.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="xs"
                variant={activeChannelSlug === null && filter !== 'channels' ? 'secondary' : 'outline'}
                className="touch-or-compact:min-h-11"
                onClick={() => {
                  setActiveChannelSlug(null);
                  if (filter === 'channels') setFilter('all');
                }}
              >
                All rooms
              </Button>
              {channels.map((channel) => {
                const selected = activeChannelSlug === channel.slug;
                return (
                  <DisplayTarget
                    key={channel.slug}
                    input={{
                      id: `coord-channel:${channel.slug}`,
                      domain: 'coordination.channel',
                      kind: 'channel-pill',
                      surface: 'inspector',
                      payload: channel,
                      context: { compact: true },
                    }}
                    fallback={
                      <Button
                        type="button"
                        size="xs"
                        variant={selected ? 'secondary' : 'outline'}
                        aria-pressed={selected}
                        className="gap-1 touch-or-compact:min-h-11"
                        onClick={() => {
                          const next = selected ? null : channel.slug;
                          setActiveChannelSlug(next);
                          if (next !== null) {
                            setChannelTarget(next);
                            setHistoryTouched(true);
                            setHistoryOpen(true);
                          }
                        }}
                      >
                        <Hash size={11} aria-hidden="true" />
                        <span>{channel.slug}</span>
                        <Badge variant="outline" size="sm" className="text-ui-xs">
                          {channel.messageCount}
                        </Badge>
                      </Button>
                    }
                  />
                );
              })}
            </div>
          ) : null}
          {onSendChannel !== undefined && channelComposerOpen ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submitChannelPost();
              }}
              className="flex flex-wrap items-center gap-1.5"
            >
              {activeChannelSlug === null ? (
                <div className="flex items-center gap-1">
                  <Hash size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <Input
                    aria-label="Channel room name"
                    value={channelTarget}
                    onChange={(event) => setChannelTarget(event.target.value)}
                    placeholder="council"
                    className="h-7 w-24 text-ui-xs"
                  />
                </div>
              ) : null}
              <Input
                aria-label={`Post to #${effectiveRoomSlug}`}
                value={channelDraft}
                disabled={sendingChannel}
                onChange={(event) => setChannelDraft(event.target.value)}
                placeholder={`Post to #${effectiveRoomSlug}…`}
                className="h-7 min-w-36 flex-1 text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
              />
              <Button
                type="submit"
                size="xs"
                disabled={sendingChannel || channelDraft.trim() === ''}
                className="touch-or-compact:min-h-11"
              >
                <PaperPlaneRight size={11} aria-hidden="true" />
                <span>{sendingChannel ? 'Posting…' : 'Post'}</span>
              </Button>
            </form>
          ) : null}
          {channelError !== null ? (
            <Alert variant="destructive" className="px-2.5 py-1.5 text-ui-xs">
              <WarningCircle size={13} aria-hidden="true" />
              <AlertDescription className="text-ui-xs">{channelError}</AlertDescription>
            </Alert>
          ) : null}
        </div>
      ) : null}

      {messages.length > pending.length ? (
        <Collapsible
          open={historyOpen}
          onOpenChange={(open) => {
            setHistoryTouched(true);
            setHistoryOpen(open);
          }}
          className="mt-4"
        >
          <CollapsibleTrigger
            variant="subtle"
            className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-ui-xs touch-or-compact:min-h-11"
          >
            <span className="flex items-center gap-1.5">
              <CaretRight
                size={10}
                aria-hidden="true"
                className={cn('transition-transform', historyOpen ? 'rotate-90' : '')}
              />
              <ChatCircleDots size={13} aria-hidden="true" />
              <span>{`History (${resolvedHistory.length})`}</span>
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <SearchInput
                aria-label="Search messages"
                value={query}
                onValueChange={setQuery}
                placeholder="Search messages…"
                wrapperClassName="min-w-36 flex-1"
                className="h-7 text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
              />
              <Select
                aria-label="Message filter"
                value={filter}
                onValueChange={(value) => {
                  setFilter(value as HistoryFilter);
                  if (value !== 'channels') setActiveChannelSlug(null);
                }}
                wrapperClassName="w-auto shrink-0"
                className="h-7 min-h-7 w-auto pl-2 pr-1.5 text-ui-xs touch-or-compact:h-9"
              >
                <SelectItem value="all" label="All messages">
                  All messages
                </SelectItem>
                <SelectItem value="questions" label="Questions">
                  Questions
                </SelectItem>
                <SelectItem value="escalations" label="Escalations">
                  Escalations
                </SelectItem>
                <SelectItem value="updates" label="Updates">
                  Updates
                </SelectItem>
                <SelectItem value="channels" label="Channels">
                  Channels
                </SelectItem>
              </Select>
            </div>
            {resolvedHistory.length === 0 ? (
              <EmptyState
                variant="list"
                title="No messages match this filter yet."
                action={
                  filter !== 'all' || activeChannelSlug !== null || query.trim() !== '' ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="touch-or-compact:min-h-11"
                      onClick={() => {
                        setFilter('all');
                        setActiveChannelSlug(null);
                        setQuery('');
                      }}
                    >
                      Reset filters
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="space-y-1.5">
                {resolvedHistory.map((message) => (
                  <CoordMessageCard
                    key={message.id}
                    message={message}
                    byAddress={byAddress}
                    onOpenAgent={onOpenAgent}
                    onOpenChat={onOpenChat}
                  />
                ))}
              </div>
            )}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}

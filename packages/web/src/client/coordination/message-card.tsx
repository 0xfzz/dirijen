/**
 * Shared coordination message card used by Inbox and participant detail for
 * pending questions/escalations and resolved message history.
 */

import { channelSlug, isChannelAddress } from '@dirijen/web-sdk';
import type { CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Button,
  CopyButton,
  defineSurface,
  Input,
  Slot,
  StatusBadge,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ChatCircle, PaperPlaneRight, WarningCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { coordinationErrorCopy } from '../lib/coordination-target-errors.ts';
import { messageKindMeta } from './registry.ts';
import { isAttentionMessageKind, isPendingMessage } from './selectors.ts';

export function participantLabel(
  address: string,
  byAddress: ReadonlyMap<string, CoordParticipantDto>,
): string {
  if (isChannelAddress(address)) return `#${channelSlug(address)}`;
  const found = byAddress.get(address);
  if (found !== undefined) return found.name?.trim() || found.role;
  return address.startsWith('agent:') ? address.slice(6, 14) : address;
}

export interface CoordMessageCardProps {
  readonly message: CoordMessageDto;
  readonly byAddress: ReadonlyMap<string, CoordParticipantDto>;
  readonly onReply?:
    | ((
        messageId: string,
        payload: { readonly answer?: string; readonly option?: string; readonly detail?: string },
      ) => Promise<void>)
    | undefined;
  readonly onOpenAgent?: ((participant: CoordParticipantDto) => void) | undefined;
  readonly onOpenChat?: ((sessionId: string) => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
  readonly highlightPending?: boolean | undefined;
}

export const CoordMessageCard = defineSurface('agents.messageCard', CoordMessageCardView);

function CoordMessageCardView({
  message,
  byAddress,
  onReply,
  onOpenAgent,
  onOpenChat,
  onOpenInbox,
  highlightPending = false,
}: CoordMessageCardProps) {
  const [replyText, setReplyText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justAnswered, setJustAnswered] = useState(false);

  const from = byAddress.get(message.from);
  const meta = messageKindMeta(message.kind);
  const fromLabel = participantLabel(message.from, byAddress);
  const toLabel = participantLabel(message.to, byAddress);
  const canReply = onReply !== undefined && isPendingMessage(message);
  const canOpenChat = from?.sessionId !== null && from?.sessionId !== undefined && onOpenChat !== undefined;
  const canOpenInbox = isAttentionMessageKind(message.kind) && onOpenInbox !== undefined;

  const submitAnswer = async (payload: {
    readonly answer?: string;
    readonly option?: string;
  }): Promise<void> => {
    if (onReply === undefined) return;
    setSubmitting(true);
    setError(null);
    try {
      await onReply(message.id, payload);
      setReplyText('');
      setJustAnswered(true);
    } catch (caught) {
      const text = describeError(caught);
      if (/already (answered|resolved)|\bINVALID_STATE\b/i.test(text)) {
        setError('Already answered — refreshed.');
      } else {
        setError(coordinationErrorCopy(caught).message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const awaitingAnswer = canReply && highlightPending;
  const delegatedAwaitingReply =
    !awaitingAnswer && message.kind === 'instruction' && isPendingMessage(message);
  const card = (
    <div
      data-slot="coord-message-card"
      data-ui="coordination-message-card"
      data-message-id={message.id}
      data-kind={message.kind}
      data-status={message.status}
      className={cn(
        'group/message rounded-xl border p-3 text-ui-xs transition-colors',
        awaitingAnswer && 'border-warning-border bg-warning-soft',
        delegatedAwaitingReply && 'border-info-border bg-info-soft',
        !awaitingAnswer && !delegatedAwaitingReply && 'border-border bg-card',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {awaitingAnswer ? (
            <span className="inline-flex min-w-0 items-center gap-1 font-medium text-warning">
              <WarningCircle size={13} aria-hidden="true" />
              <span>Agent asks</span>
            </span>
          ) : delegatedAwaitingReply ? (
            <span className="min-w-0 truncate font-medium text-info">
              {`Delegated task sent to ${toLabel} · pending reply`}
            </span>
          ) : (
            <span className="min-w-0 truncate font-semibold text-foreground">{`Message to ${toLabel}`}</span>
          )}
          {isChannelAddress(message.to) ? (
            <StatusBadge tone="info" size="sm">
              {`#${channelSlug(message.to)}`}
            </StatusBadge>
          ) : null}
          {!awaitingAnswer && !delegatedAwaitingReply ? (
            <StatusBadge tone={meta.tone} size="sm">
              {meta.label}
            </StatusBadge>
          ) : null}
          {message.deliveryState === 'undeliverable' ? (
            <StatusBadge tone="warning" size="sm">
              Not delivered
            </StatusBadge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <CopyButton
            text={message.id}
            label="Copy message id"
            idleText=""
            copiedText=""
            iconSize={11}
            className="h-5 min-h-0 px-1 opacity-45 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100"
          />
          <span
            className="text-ui-xs tabular-nums text-muted-foreground"
            title={`${new Date(message.createdAt).toISOString()}${message.threadId !== undefined ? ` · Thread #${message.threadId}` : ''}`}
          >
            {formatRelativeTime(message.createdAt)}
          </span>
        </div>
      </div>

      <p className="mt-1 whitespace-pre-wrap break-words type-caption text-foreground/90">{message.body}</p>
      {awaitingAnswer ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={from === undefined || onOpenAgent === undefined}
          onClick={() => {
            if (from !== undefined) onOpenAgent?.(from);
          }}
          className="mt-1 h-auto min-h-0 max-w-full truncate px-0 py-0 type-dense-table font-normal text-muted-foreground hover:bg-transparent"
        >
          {`From ${fromLabel}`}
        </Button>
      ) : null}

      {message.answer !== undefined ? (
        <div className="mt-2 rounded-md bg-positive-soft/40 px-2 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5 text-ui-xs">
            <span className="font-medium text-positive">Answered</span>
            {justAnswered ? <span className="text-muted-foreground">Just now</span> : null}
          </div>
          <p className="mt-0.5 break-words whitespace-pre-wrap type-caption text-foreground/90">
            {message.answer}
          </p>
        </div>
      ) : null}

      {error !== null ? (
        <Alert variant="warning" className="mt-1.5 px-2.5 py-1.5 text-ui-xs">
          <WarningCircle size={14} aria-hidden="true" />
          <AlertDescription className="text-ui-xs">{error}</AlertDescription>
        </Alert>
      ) : null}

      {canReply ? (
        <div className="mt-2 space-y-1.5 border-t border-border pt-2">
          {message.options !== undefined && message.options.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {message.options.map((opt) => {
                const colonIdx = opt.indexOf(':');
                const optId =
                  message.kind === 'escalation' && colonIdx > 0 ? opt.slice(0, colonIdx).trim() : opt;
                const label =
                  message.kind === 'escalation' && colonIdx > 0 ? opt.slice(colonIdx + 1).trim() : opt;
                return (
                  <Button
                    key={opt}
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={submitting}
                    data-ui="coord-message-option"
                    className="h-auto max-w-full min-h-7 justify-start whitespace-normal text-left touch-or-compact:min-h-11"
                    onClick={() =>
                      void submitAnswer(message.kind === 'escalation' ? { option: optId } : { answer: opt })
                    }
                  >
                    {label}
                  </Button>
                );
              })}
            </div>
          ) : null}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (replyText.trim() === '') return;
              void submitAnswer({ answer: replyText.trim() });
            }}
            className="flex gap-1.5 max-compact:flex-col max-compact:items-stretch"
          >
            <Input
              aria-label={`Reply to ${fromLabel}`}
              placeholder="Reply to agent…"
              value={replyText}
              onChange={(event) => setReplyText(event.target.value)}
              className="h-7 min-w-0 flex-1 text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
            />
            <Button
              type="submit"
              size="xs"
              disabled={submitting || replyText.trim() === ''}
              className="touch-or-compact:min-h-11"
            >
              <PaperPlaneRight size={12} aria-hidden="true" />
              <span>{submitting ? 'Replying…' : 'Reply to agent'}</span>
            </Button>
          </form>
        </div>
      ) : null}

      {canOpenChat || (!canReply && canOpenInbox) ? (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5 border-t border-border-subtle pt-1.5">
          {canOpenChat ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 px-1.5 text-ui-xs touch-or-compact:min-h-11"
              onClick={() => onOpenChat?.(from?.sessionId as string)}
            >
              <ChatCircle size={11} aria-hidden="true" />
              <span>Open chat</span>
            </Button>
          ) : null}
          {!canReply && canOpenInbox ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 px-1.5 text-ui-xs touch-or-compact:min-h-11"
              onClick={onOpenInbox}
            >
              Open in Inbox
            </Button>
          ) : null}
        </div>
      ) : null}
      <Slot id="agents.inbox.card.actions" context={{ message, byAddress }} className="mt-1.5" />
    </div>
  );
  return (
    <DisplayTarget
      input={{
        id: `coord-message:${message.id}`,
        domain: 'coordination.message',
        kind: message.kind,
        surface: 'inspector',
        payload: message,
        context: { compact: false },
      }}
      fallback={card}
    />
  );
}

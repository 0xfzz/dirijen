/**
 * Glance Card: compact, strictly non-technical agent popover with inline
 * unblock actions (Allow / Decline / Reply), Open chat, and the one-click
 * bridge into the full Agents inspector.
 */

import type { CoordMessageDto } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import {
  type AgentAvatarExpression,
  Button,
  cn,
  IconButton,
  Input,
  Overridable,
  Slot,
  StatusBadge,
} from '@dirijen/web-sdk/ui';
import {
  ArrowRight,
  CaretLeft,
  CaretRight,
  ChatCircle,
  Check,
  PaperPlaneRight,
  X,
} from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { createKeyboardPort, type KeyboardPort } from '../../thread/keyboard-port.ts';
import { coordinationErrorCopy } from '../../lib/coordination-target-errors.ts';
import { CrewCreature } from './crew-creature.tsx';
import type { CrewMotion, CrewReplyPayload } from './crew-shared.ts';
import { type CrewParticipantView, sanitizeCrewText } from './model.ts';

interface ParsedOption {
  readonly id: string;
  readonly label: string;
}

function parseOptions(message: CoordMessageDto): ParsedOption[] {
  const raw = message.options ?? [];
  return raw.map((option) => {
    const colon = option.indexOf(':');
    if (message.kind === 'escalation' && colon > 0) {
      const id = option.slice(0, colon).trim();
      const label = option.slice(colon + 1).trim();
      return { id, label: sanitizeCrewText(label, 60) ?? 'Option' };
    }
    return { id: option, label: sanitizeCrewText(option, 60) ?? 'Option' };
  });
}

const ALLOW_RE = /(allow|approve|accept|yes|ok|grant)/i;
const DECLINE_RE = /(deny|decline|reject|no\b|cancel|block)/i;

function approvalPayloads(
  message: CoordMessageDto,
  options: readonly ParsedOption[],
): { readonly allow?: CrewReplyPayload; readonly decline?: CrewReplyPayload } {
  if (message.kind !== 'escalation') return {};
  const allow = options.find((option) => ALLOW_RE.test(option.id) || ALLOW_RE.test(option.label));
  const decline = options.find((option) => DECLINE_RE.test(option.id) || DECLINE_RE.test(option.label));
  if (allow !== undefined || decline !== undefined) {
    return {
      ...(allow !== undefined ? { allow: { option: allow.id } } : {}),
      ...(decline !== undefined ? { decline: { option: decline.id } } : {}),
    };
  }
  if (options.length === 0) {
    return { allow: { answer: 'allow' }, decline: { answer: 'deny' } };
  }
  return {};
}

export interface CrewGlanceCardPager {
  readonly index: number;
  readonly total: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}

export interface CrewGlanceCardProps {
  readonly view: CrewParticipantView;
  readonly pager?: CrewGlanceCardPager | undefined;
  readonly motion: CrewMotion;
  readonly thanks?: boolean | undefined;
  readonly embedded?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly connected?: boolean | undefined;
  readonly run?: import('@dirijen/web-sdk/client').CoordRunDto | null | undefined;
  readonly stateCount?: number | undefined;
  readonly onReply: (messageId: string, payload: CrewReplyPayload) => Promise<void>;
  readonly onResponded: (participantId: string) => void;
  readonly onOpenChat: (sessionId: string) => void;
  readonly onOpenDetails: (participantId: string) => void;
  readonly keyboard?: KeyboardPort | undefined;
}

function formatPeerList(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names[0]}, ${names[1]} & ${names.length - 2} more`;
}

export function CrewGlanceCard({
  view,
  pager,
  motion,
  thanks = false,
  embedded = false,
  connected = true,
  run = null,
  stateCount,
  onReply,
  onResponded,
  onOpenChat,
  onOpenDetails,
  keyboard,
}: CrewGlanceCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewExpression, setPreviewExpression] = useState<AgentAvatarExpression | null>(null);

  useEffect(() => {
    if (pager === undefined || pager.total <= 1) return;
    const keyboardPort = keyboard ?? createKeyboardPort();
    return keyboardPort.bindKeydown((event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const target = event.target;
      const card = cardRef.current;
      if (card === null || !(target instanceof Node) || !card.contains(target)) return;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      event.preventDefault();
      if (event.key === 'ArrowLeft') pager.onPrev();
      else pager.onNext();
    });
  }, [keyboard, pager]);

  const pending = view.pendingAsk;
  const message = pending?.message;
  const options = message !== undefined ? parseOptions(message) : [];
  const approvals = message !== undefined ? approvalPayloads(message, options) : {};
  const questionOptions = message?.kind === 'question' ? options : [];

  const submit = async (payload: CrewReplyPayload): Promise<void> => {
    if (message === undefined || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onReply(message.id, payload);
      setAnswered(true);
      setReplyText('');
      setReplyOpen(false);
      onResponded(view.id);
    } catch (caught) {
      const raw = describeError(caught);
      if (/already (answered|resolved)|\bINVALID_STATE\b/i.test(raw)) {
        setError('Already answered — refreshed.');
        onResponded(view.id);
      } else {
        const fallback = coordinationErrorCopy(caught).message;
        setError(sanitizeCrewText(fallback, 140) ?? 'Could not send that reply. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const canOpenChat = view.participant.sessionId !== null;
  const friendlyIntent =
    pending !== undefined
      ? pending.prompt
      : view.state === 'listening' && view.waitingOnNames.length > 0
        ? `Waiting on ${formatPeerList(view.waitingOnNames)}`
        : view.inspectingNames.length > 0 && view.state === 'working'
          ? `Reviewing ${formatPeerList(view.inspectingNames)}'s changes`
          : view.recentStateCue !== null && view.state !== 'needs-you'
            ? `${view.intent} · ${view.recentStateCue}`
            : view.intent;

  const body = (
    <div
      ref={cardRef}
      data-ui="crew-glance-card"
      data-participant-id={view.id}
      data-state={view.state}
      className={cn(
        'w-full min-w-0 text-ui-xs',
        embedded ? 'space-y-2.5' : 'space-y-2.5 rounded-xl border border-border bg-popover p-3 shadow-elev-2',
      )}
    >
      <div className="flex items-start gap-2.5">
        <CrewCreature
          view={view}
          size={46}
          motion={motion}
          labels="always"
          roleFlair={false}
          showLabel={false}
          connected={connected}
          thanks={thanks}
          hovered
          {...(previewExpression !== null ? { expressionOverride: previewExpression } : {})}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-ui-sm font-semibold text-foreground">{view.name}</span>
            <StatusBadge tone={view.tone} size="sm" pulse={view.state === 'working'}>
              {view.stateLabel}
            </StatusBadge>
          </div>
          <div className="mt-0.5 truncate text-ui-xs text-muted-foreground">
            {`${view.roleLabel} · ${view.elapsedLabel}`}
          </div>
        </div>
        {pager !== undefined && pager.total > 1 ? (
          <div data-ui="crew-glance-pager" className="flex shrink-0 items-center gap-0.5">
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              label="Previous agent"
              onClick={pager.onPrev}
              className="size-7 text-muted-foreground hover:text-foreground"
            >
              <CaretLeft size={12} aria-hidden="true" />
            </IconButton>
            <span className="min-w-7 text-center text-ui-xs tabular-nums text-muted-foreground">
              {`${pager.index + 1} / ${pager.total}`}
            </span>
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              label="Next agent"
              onClick={pager.onNext}
              className="size-7 text-muted-foreground hover:text-foreground"
            >
              <CaretRight size={12} aria-hidden="true" />
            </IconButton>
          </div>
        ) : null}
      </div>

      <p className="m-0 type-caption break-words text-foreground/90">{friendlyIntent}</p>

      {pending !== undefined && message !== undefined ? (
        <div className="space-y-2 border-t border-border pt-2">
          {approvals.allow !== undefined || approvals.decline !== undefined ? (
            <div className="flex flex-wrap gap-1.5">
              {approvals.allow !== undefined ? (
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  data-ui="crew-glance-allow"
                  loading={submitting}
                  disabled={answered}
                  onClick={() => void submit(approvals.allow as CrewReplyPayload)}
                  onPointerEnter={() => setPreviewExpression('happy')}
                  onPointerLeave={() => setPreviewExpression(null)}
                  onFocus={() => setPreviewExpression('happy')}
                  onBlur={() => setPreviewExpression(null)}
                  className="touch-or-compact:min-h-11"
                >
                  <Check size={12} aria-hidden="true" />
                  <span>Allow</span>
                </Button>
              ) : null}
              {approvals.decline !== undefined ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-ui="crew-glance-decline"
                  disabled={submitting || answered}
                  onClick={() => void submit(approvals.decline as CrewReplyPayload)}
                  onPointerEnter={() => setPreviewExpression('droopy')}
                  onPointerLeave={() => setPreviewExpression(null)}
                  onFocus={() => setPreviewExpression('droopy')}
                  onBlur={() => setPreviewExpression(null)}
                  className="touch-or-compact:min-h-11"
                >
                  <X size={12} aria-hidden="true" />
                  <span>Decline</span>
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-ui="crew-glance-reply-toggle"
                disabled={submitting || answered}
                onClick={() => setReplyOpen((open) => !open)}
                className="touch-or-compact:min-h-11"
              >
                <ChatCircle size={12} aria-hidden="true" />
                <span>Reply</span>
              </Button>
            </div>
          ) : null}

          {questionOptions.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {questionOptions.slice(0, 4).map((option) => (
                <Button
                  key={option.id}
                  type="button"
                  size="xs"
                  variant="outline"
                  data-ui="crew-glance-option"
                  disabled={submitting || answered}
                  onClick={() => void submit({ answer: option.id })}
                  className="h-auto min-h-7 max-w-full justify-start whitespace-normal text-left touch-or-compact:min-h-11"
                >
                  {option.label}
                </Button>
              ))}
            </div>
          ) : null}

          {approvals.allow === undefined && approvals.decline === undefined ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-ui="crew-glance-reply-toggle"
              disabled={submitting || answered}
              onClick={() => setReplyOpen(true)}
              className="touch-or-compact:min-h-11"
            >
              <ChatCircle size={12} aria-hidden="true" />
              <span>Reply</span>
            </Button>
          ) : null}

          {replyOpen ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = replyText.trim();
                if (trimmed === '') return;
                void submit({ answer: trimmed });
              }}
              className="flex gap-1.5 max-compact:flex-col"
            >
              <Input
                aria-label={`Reply to ${view.name}`}
                placeholder="Quick reply…"
                value={replyText}
                disabled={submitting || answered}
                onChange={(event) => setReplyText(event.target.value)}
                className="h-8 min-w-0 flex-1 text-ui-xs touch-or-compact:h-10 touch-or-compact:text-ui-xl"
              />
              <Button
                type="submit"
                size="xs"
                loading={submitting}
                disabled={answered || replyText.trim() === ''}
                className="touch-or-compact:min-h-11"
              >
                <PaperPlaneRight size={12} aria-hidden="true" />
                <span>Send</span>
              </Button>
            </form>
          ) : null}

          {error !== null ? (
            <p className="m-0 text-ui-xs text-destructive" role="status">
              {error}
            </p>
          ) : null}
          {answered ? (
            <p className="m-0 text-ui-xs text-positive" role="status">
              Thanks — sent to {view.name}.
            </p>
          ) : null}
        </div>
      ) : null}

      <Slot id="coordination.crew.glance.actions" context={{ view, run, stateCount }} />

      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border pt-2">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-ui="crew-glance-open-chat"
          disabled={!canOpenChat}
          onClick={() => {
            if (view.participant.sessionId !== null) onOpenChat(view.participant.sessionId);
          }}
          className="h-7 px-1.5 text-ui-xs touch-or-compact:min-h-11"
        >
          <ChatCircle size={11} aria-hidden="true" />
          <span>Open chat</span>
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-ui="crew-glance-open-details"
          onClick={() => onOpenDetails(view.id)}
          className="h-7 px-1.5 text-ui-xs touch-or-compact:min-h-11"
        >
          <span>View details</span>
          <ArrowRight size={11} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );

  return (
    <Overridable
      id="coordination.crew.glance"
      props={{ view, motion, run, stateCount }}
      fallback={() => body}
    />
  );
}

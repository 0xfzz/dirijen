/**
 * A delegated task in the chat that sent it: its progress and, once done, its
 * result. The chat that received it shows who asked.
 */
import { type DelegationDto, type DelegationState, isDelegationOpen, type Message } from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import { Button, defineSurface, useToast } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle,
  CircleNotch,
  Clock,
  HourglassMedium,
  type Icon,
  MinusCircle,
  Question,
  XCircle,
} from '@phosphor-icons/react';
import { useState } from 'react';
import { useApp } from '../hooks/app-context.tsx';
import { useShellActions } from '../lib/shell-actions.ts';
import { useNow } from '../thread/use-now.ts';
import { delegationOfPrompt } from './delegation-selectors.ts';
import { useDelegations } from './use-delegations.ts';

interface StateLook {
  readonly label: string;
  readonly icon: Icon;
  readonly tone: string;
}

/** Each state is a word and an icon, never colour alone. */
const STATE_LOOK: Readonly<Record<DelegationState, StateLook>> = {
  planned: { label: 'Waiting for agent', icon: HourglassMedium, tone: 'text-muted-foreground' },
  submitted: { label: 'Queued', icon: Clock, tone: 'text-muted-foreground' },
  working: { label: 'Working', icon: CircleNotch, tone: 'text-info' },
  input_required: { label: 'Needs you', icon: Question, tone: 'text-warning' },
  completed: { label: 'Done', icon: CheckCircle, tone: 'text-success' },
  failed: { label: 'Failed', icon: XCircle, tone: 'text-destructive' },
  canceled: { label: 'Canceled', icon: MinusCircle, tone: 'text-muted-foreground' },
  rejected: { label: 'Rejected', icon: XCircle, tone: 'text-destructive' },
};

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Long enough that three lines cannot hold it. */
const needsExpander = (text: string): boolean => text.length > 220 || text.split('\n').length > 3;

export interface DelegationCardProps {
  readonly delegation: DelegationDto;
  readonly targetTitle: string;
  readonly elapsedMs: number;
  readonly busy?: boolean | undefined;
  readonly onOpen: () => void;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onContinue: () => void;
}

export const DelegationCard = defineSurface('transcript.delegationCard', DelegationCardView);

function DelegationCardView({
  delegation,
  targetTitle,
  elapsedMs,
  busy = false,
  onOpen,
  onCancel,
  onRetry,
  onContinue,
}: DelegationCardProps) {
  const [expanded, setExpanded] = useState(false);
  const { state, brief, resultSummary, resultTruncated, error } = delegation;
  const look = STATE_LOOK[state];
  const StateIcon = look.icon;

  return (
    <article
      data-ui="delegation-card"
      data-state={state}
      aria-label={`Task delegated to ${targetTitle}: ${look.label}`}
      className="w-full min-w-0 space-y-2 rounded-xl border border-border bg-card px-3 py-2.5"
    >
      <header className="flex min-w-0 items-center gap-2">
        <ArrowUpRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate type-label text-foreground" title={targetTitle}>
          {targetTitle}
        </span>
        <span role="status" className={cn('flex shrink-0 items-center gap-1 type-caption', look.tone)}>
          <StateIcon
            size={13}
            aria-hidden="true"
            className={state === 'working' ? 'animate-spin' : undefined}
          />
          {look.label}
          {state === 'planned' || state === 'canceled' || state === 'rejected'
            ? null
            : ` · ${formatElapsed(elapsedMs)}`}
        </span>
      </header>
      <SentBrief planned={state === 'planned'} brief={brief} />
      {error === null ? null : <p className="break-words type-caption text-destructive">{error}</p>}
      {resultSummary === null ? null : (
        <div className="space-y-1">
          <p
            className={cn(
              'whitespace-pre-wrap break-words type-body text-foreground',
              !expanded && 'line-clamp-3',
            )}
          >
            {resultSummary}
            {expanded && resultTruncated ? '… (open the chat for the rest)' : ''}
          </p>
          {needsExpander(resultSummary) ? (
            <Button type="button" variant="link" size="xs" onClick={() => setExpanded((value) => !value)}>
              {expanded ? 'Show less' : 'Show more'}
            </Button>
          ) : null}
        </div>
      )}
      <CardActions
        delegation={delegation}
        busy={busy}
        onOpen={onOpen}
        onCancel={onCancel}
        onRetry={onRetry}
        onContinue={onContinue}
      />
    </article>
  );
}

/** The task the agent wrote, or why there is none yet. */
function SentBrief({ planned, brief }: { readonly planned: boolean; readonly brief: string }) {
  const [shown, setShown] = useState(false);
  if (planned) return <p className="type-caption text-muted-foreground">It will hand over when ready.</p>;
  return (
    <div className="space-y-1">
      <p
        data-ui="delegation-brief"
        className={cn(
          'type-caption text-muted-foreground',
          shown ? 'whitespace-pre-wrap break-words' : 'truncate',
        )}
        title={shown ? undefined : brief}
      >
        {brief}
      </p>
      {needsExpander(brief) ? (
        <Button type="button" variant="link" size="xs" onClick={() => setShown((value) => !value)}>
          {shown ? 'Hide what was sent' : 'Show what was sent'}
        </Button>
      ) : null}
    </div>
  );
}

/** What can be done with a task in its current state. */
function CardActions({
  delegation,
  busy,
  onOpen,
  onCancel,
  onRetry,
  onContinue,
}: Pick<DelegationCardProps, 'delegation' | 'busy' | 'onOpen' | 'onCancel' | 'onRetry' | 'onContinue'>) {
  const { state, consumedAt } = delegation;
  if (state === 'planned') {
    return (
      <div className="flex justify-end touch-or-compact:flex-col">
        <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={onCancel}>
          Remove
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 touch-or-compact:flex-col touch-or-compact:items-stretch">
      {state === 'completed' && consumedAt === null ? (
        <Button type="button" size="xs" disabled={busy} onClick={onContinue}>
          Continue with result
        </Button>
      ) : null}
      {state === 'input_required' ? (
        <Button type="button" size="xs" onClick={onOpen}>
          Answer
        </Button>
      ) : null}
      {state === 'failed' || state === 'rejected' ? (
        <Button type="button" size="xs" disabled={busy} onClick={onRetry}>
          Retry
        </Button>
      ) : null}
      <Button type="button" variant="outline" size="xs" onClick={onOpen}>
        Open
      </Button>
      {isDelegationOpen(delegation) ? (
        <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      ) : null}
      {state === 'completed' && consumedAt !== null ? (
        <span className="type-caption text-muted-foreground">Added to this chat’s context</span>
      ) : null}
    </div>
  );
}

const UNKNOWN_CHAT = 'Another chat';

export const DelegationTranscriptRow = defineSurface('transcript.delegationRow', DelegationTranscriptRowView);

/** The transcript row for one sent task: reads it from the store and acts on it. */
function DelegationTranscriptRowView({ delegationId }: { readonly delegationId: string }) {
  const { delegations, sessions, refresh } = useDelegations();
  const delegation = delegations.find((task) => task.id === delegationId);
  const { client } = useApp();
  const shellActions = useShellActions();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const now = useNow(delegation !== undefined && isDelegationOpen(delegation));
  if (delegation === undefined) return null;
  const title = sessions.get(delegation.targetSessionId)?.title ?? UNKNOWN_CHAT;

  const act = (action: () => Promise<unknown>): void => {
    setBusy(true);
    void action()
      .then(() => refresh())
      .catch((error: unknown) => toast.push(describeError(error, 'That did not work.'), 'destructive'))
      .finally(() => setBusy(false));
  };

  return (
    <div data-message-id={`delegation:${delegation.id}`} className="flex min-w-0 justify-start">
      <DelegationCard
        delegation={delegation}
        targetTitle={title}
        elapsedMs={(isDelegationOpen(delegation) ? now : delegation.updatedAt) - delegation.createdAt}
        busy={busy}
        onOpen={() => shellActions?.openSessions([delegation.targetSessionId])}
        onCancel={() => act(() => client.cancelDelegation(delegation.id))}
        onRetry={() =>
          act(() =>
            client.createDelegation({
              sourceSessionId: delegation.sourceSessionId,
              targetSessionId: delegation.targetSessionId,
              brief: delegation.brief,
              includeContext: delegation.includeContext,
              clientRequestId: crypto.randomUUID(),
            }),
          )
        }
        onContinue={() =>
          act(() =>
            client.prompt(delegation.sourceSessionId, {
              text: `Continue with the result from “${title}”.`,
              clientRequestId: crypto.randomUUID(),
              onBusy: 'queue',
            }),
          )
        }
      />
    </div>
  );
}

export const DelegatedFromHeader = defineSurface('transcript.delegatedFrom', DelegatedFromHeaderView);

/** Above a brief that another chat sent here. */
function DelegatedFromHeaderView({ message }: { readonly message: Message }) {
  const { delegations, sessions } = useDelegations();
  const shellActions = useShellActions();
  const delegation = delegationOfPrompt(delegations, message);
  if (delegation === undefined) return null;
  const title = sessions.get(delegation.sourceSessionId)?.title ?? UNKNOWN_CHAT;
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      data-ui="delegated-from"
      className="max-w-full gap-1 text-muted-foreground"
      onClick={() => shellActions?.openSessions([delegation.sourceSessionId])}
    >
      <ArrowDownRight size={12} aria-hidden="true" />
      <span className="truncate">Delegated from “{title}”</span>
    </Button>
  );
}

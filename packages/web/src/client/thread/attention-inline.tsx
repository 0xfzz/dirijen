/**
 * The inline attention card in the transcript.
 *
 * The block carries a `requestId` but not the `generation` a stale answer is
 * rejected against, nor the adapter's capabilities. So the real work happens
 * behind the `AttentionSlot` the shell provides: `lookup` returns the live
 * request (enriched with capabilities), and `answer` submits one decision.
 *
 * This file owns the *wrapper*: settling, busy state, and — most importantly —
 * turning the returned `Acceptance` into a visible message. It never treats a
 * non-`accepted` value as success.
 */

import type { Acceptance, AttentionAnswerBody, Block } from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CheckCircle, Clock, XCircle } from '@phosphor-icons/react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { type AnswerFeedback, describeAcceptance, failureMessage } from '../attention/acceptance.ts';
import { kindLabel } from '../attention/card-shell.tsx';
import { AttentionClockProvider } from '../attention/clock.tsx';
import { DeferredAttentionCard } from '../attention/deferred-attention.tsx';
import { type AnswerIntent, encodeIntent, outcomeSummary } from '../attention/encoding.ts';
import { FeedbackBanner } from '../attention/feedback-banner.tsx';
import type { AttentionRequestView } from '../attention/types.ts';
import type { NowScheduler } from './use-now.ts';

type AttentionBlock = Extract<Block, { type: 'attention' }>;

/**
 * The capability the inline card needs, supplied by the shell: look up the live
 * request (which carries the `generation` a stale answer is rejected against)
 * and submit an answer.
 *
 * `lookup` returns an `AttentionRequestView` — the request plus the adapter's
 * `AttentionCapabilities` and any recorded feedback. Widening the *value* keeps
 * the two-method shape the shell constructs, so `shell.tsx` is untouched.
 */
export interface AttentionSlot {
  lookup: (requestId: string) => AttentionRequestView | undefined;
  answer: (requestId: string, body: AttentionAnswerBody) => Promise<Acceptance>;
}

const AttentionSlotContext = createContext<AttentionSlot | null>(null);

export function AttentionSlotProvider({
  slot,
  children,
}: {
  slot: AttentionSlot;
  children?: ReactNode | undefined;
}) {
  return <AttentionSlotContext.Provider value={slot}>{children}</AttentionSlotContext.Provider>;
}

function useAttentionSlot(): AttentionSlot | null {
  return useContext(AttentionSlotContext);
}

/** The receipt's glyph stays on the neutral ladder: history is quiet, not a verdict. */
function settledIcon(outcome: AttentionBlock['outcome']): ReactNode {
  if (outcome === undefined || outcome.type === 'deferred')
    return <Clock size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />;
  switch (outcome.type) {
    case 'selected':
    case 'answers':
    case 'submitted':
    case 'approved':
      return <CheckCircle size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />;
    case 'rejected':
    case 'cancelled':
    case 'timed_out':
      return <XCircle size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
}

/**
 * One quiet line: what was decided (bold), the request it was about, and when.
 * Text is `data-untrusted`; the title is rendered as a text node only.
 */
function SettledReceipt({ block }: { block: AttentionBlock }) {
  const summary =
    block.outcome === undefined
      ? ''
      : outcomeSummary(block.outcome, { options: block.options, questions: block.questions });
  const when = formatRelativeTime(block.at);
  return (
    <div
      data-block="attention"
      data-settled="true"
      data-attention-id={block.requestId}
      className="flex items-center gap-2 rounded-ui-lg border border-border-subtle bg-surface-subtle px-3 py-1.5 text-ui-xs text-muted-foreground"
    >
      {settledIcon(block.outcome)}
      <span className="flex min-w-0 flex-1 items-baseline gap-1">
        {summary === '' ? null : (
          <span data-untrusted="text" className="shrink-0 font-semibold text-foreground">
            {summary}
          </span>
        )}
        <span data-untrusted="text" className="min-w-0 truncate">
          {summary === '' ? block.title : `· ${block.title}`}
        </span>
      </span>
      {block.kind === 'permission' ? null : (
        <span className="shrink-0 text-subtle-foreground">{kindLabel(block.kind)}</span>
      )}
      {when === '' ? null : <span className="shrink-0 tabular-nums">{when}</span>}
    </div>
  );
}

const SettledCard = defineSurface('attention.settled', SettledCardView);

/** A settled request: quiet 1-line audit receipt, overridable by plugins. */
function SettledCardView({ block }: { block: AttentionBlock }) {
  return <SettledReceipt block={block} />;
}

/** A block with no live request behind it: answered elsewhere, or gone. */
function GoneCard({ block, note }: { block: AttentionBlock; note: string }) {
  return (
    <div
      data-block="attention"
      data-live="false"
      data-attention-id={block.requestId}
      className="flex items-center gap-2 rounded-md px-1.5 py-1 text-ui-xs text-muted-foreground"
    >
      <Clock size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      <span data-untrusted="text" className="min-w-0 flex-1 truncate">
        {block.title}
      </span>
      <span className="shrink-0 text-subtle-foreground">{note}</span>
    </div>
  );
}

export interface AttentionInlineProps {
  readonly block: AttentionBlock;
  /** Host-supplied fixed clock value; disables the live countdown ticker. */
  readonly now?: number | undefined;
  /** Injected clock for the card countdown. */
  readonly clock?: (() => number) | undefined;
  /** Injected timer scheduler for tests/embedding. */
  readonly scheduler?: NowScheduler | undefined;
  readonly intervalMs?: number | undefined;
}

export function AttentionInline({ block, now, clock, scheduler, intervalMs }: AttentionInlineProps) {
  const slot = useAttentionSlot();
  const view = slot?.lookup(block.requestId);
  const [busy, setBusy] = useState(false);
  const [localFeedback, setLocalFeedback] = useState<AnswerFeedback | null>(null);

  // A transcript block with an `outcome` is settled: show what was decided and
  // stop offering controls, whatever the live list still says.
  if (block.outcome !== undefined) return <SettledCard block={block} />;

  // Prefer this card's own result; fall back to the hook's ledger so a remount
  // (a transcript re-render) still shows the honest acceptance.
  const feedback = localFeedback ?? view?.feedback ?? null;

  const send = async (intent: AnswerIntent): Promise<void> => {
    if (slot === null || view === undefined) return;
    setBusy(true);
    setLocalFeedback(null);
    try {
      const acceptance = await slot.answer(view.id, encodeIntent(view, intent));
      setLocalFeedback(describeAcceptance(acceptance));
    } catch (caught) {
      setLocalFeedback(failureMessage(describeError(caught)));
    } finally {
      setBusy(false);
    }
  };

  if (view === undefined) {
    return (
      <div className="space-y-2">
        <GoneCard block={block} note="This request is no longer pending." />
        {feedback === null ? null : <FeedbackBanner feedback={feedback} />}
      </div>
    );
  }

  return (
    <div
      tabIndex={-1}
      className="space-y-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-live="true"
      data-attention-id={block.requestId}
    >
      {busy ? (
        <div role="status" aria-live="polite" className="sr-only">
          Sending your answer…
        </div>
      ) : null}
      <div className={cn(busy ? 'pointer-events-none' : '')} aria-busy={busy}>
        <AttentionClockProvider
          expiresAt={view.expiresAt}
          {...(now !== undefined ? { now } : {})}
          {...(clock !== undefined ? { clock } : {})}
          {...(scheduler !== undefined ? { scheduler } : {})}
          {...(intervalMs !== undefined ? { intervalMs } : {})}
        >
          <DeferredAttentionCard
            key={`${view.id}:${view.generation}`}
            request={view}
            capabilities={view.capabilities}
            busy={busy}
            answer={(intent) => {
              void send(intent);
            }}
          />
        </AttentionClockProvider>
      </div>
      {feedback === null ? null : <FeedbackBanner feedback={feedback} />}
    </div>
  );
}

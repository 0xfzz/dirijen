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
import { Badge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CircleNotch } from '@phosphor-icons/react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { type AnswerFeedback, describeAcceptance, failureMessage } from '../attention/acceptance.ts';
import { kindLabel, SafeText } from '../attention/card-shell.tsx';
import { AttentionCard } from '../attention/dispatcher.tsx';
import { type AnswerIntent, encodeIntent, outcomeSummary } from '../attention/encoding.ts';
import { FeedbackBanner } from '../attention/feedback-banner.tsx';
import type { AttentionRequestView } from '../attention/types.ts';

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

export function AttentionSlotProvider({ slot, children }: { slot: AttentionSlot; children: ReactNode }) {
  return <AttentionSlotContext.Provider value={slot}>{children}</AttentionSlotContext.Provider>;
}

function useAttentionSlot(): AttentionSlot | null {
  return useContext(AttentionSlotContext);
}

function Header({ children }: { children: ReactNode }) {
  return <div className="mb-3 flex items-center gap-2">{children}</div>;
}

/** A settled request, as it appears once core has recorded an outcome. */
function SettledCard({ block }: { block: AttentionBlock }) {
  return (
    <div
      data-block="attention"
      data-settled="true"
      className="rounded-lg border border-border bg-muted/40 p-3"
    >
      <Header>
        <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-muted-foreground">
          {block.title}
        </span>
        <Badge variant="outline" className="shrink-0">
          {kindLabel(block.kind)}
        </Badge>
      </Header>
      {block.detail === undefined ? null : <SafeText className="mb-1">{block.detail}</SafeText>}
      <div className="text-ui-2xs text-muted-foreground">
        {block.outcome === undefined ? '' : outcomeSummary(block.outcome)}
      </div>
    </div>
  );
}

/** A block with no live request behind it: answered elsewhere, or gone. */
function GoneCard({ block, note }: { block: AttentionBlock; note: string }) {
  return (
    <div data-block="attention" data-live="false" className="rounded-lg border border-border p-3">
      <Header>
        <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-muted-foreground">
          {block.title}
        </span>
        <Badge variant="outline" className="shrink-0">
          {kindLabel(block.kind)}
        </Badge>
      </Header>
      {block.detail === undefined ? null : <SafeText className="mb-1">{block.detail}</SafeText>}
      <div className="text-ui-2xs text-muted-foreground">{note}</div>
    </div>
  );
}

export function AttentionInline({ block }: { block: AttentionBlock }) {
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
    <div className="space-y-2" data-live="true">
      {busy ? (
        <div className="flex items-center gap-1.5 text-ui-2xs text-muted-foreground">
          <CircleNotch
            size={12}
            weight="duotone"
            className="shrink-0 animate-spin text-info"
            aria-hidden="true"
          />
          Sending your answer…
        </div>
      ) : null}
      <div
        className={cn('transition-opacity', busy ? 'pointer-events-none opacity-70' : '')}
        aria-busy={busy}
      >
        <AttentionCard
          key={`${view.id}:${view.generation}`}
          request={view}
          capabilities={view.capabilities}
          busy={busy}
          answer={(intent) => {
            void send(intent);
          }}
        />
      </div>
      {feedback === null ? null : <FeedbackBanner feedback={feedback} />}
    </div>
  );
}

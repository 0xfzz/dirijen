/**
 * One line of compaction feedback, from what the harness actually reported.
 *
 * The server used to answer `202 accepted` and the menu said "Compaction
 * requested." — a sentence that is true whether the summary was written or the
 * harness refused ("nothing to compact"). The outcome now travels back, so the
 * note can state the result, and its tone can be right: a compaction that ran
 * and failed is reported in red, not green.
 */
import type { CompactionOutcome } from '@dirijen/web-sdk';
import type { ToastVariant } from '@dirijen/web-sdk/ui';
import { formatTokens } from '../../lib/context-usage.ts';

export interface CompactionNote {
  note: string;
  variant: ToastVariant;
}

/** "Context compacted · 64k → 18k", or the harness's own reason for failing. */
export function compactionNote(outcome: CompactionOutcome): CompactionNote {
  if (outcome.status === 'failed') {
    const reason = outcome.message?.trim();
    return {
      note: reason ? `Compaction failed: ${reason}` : 'Compaction failed.',
      variant: 'destructive',
    };
  }

  if (outcome.status === 'unknown') {
    // The operation finished and nobody said what it did. Claiming success would
    // be an invention; saying so is useful, because the harness is the problem.
    return { note: 'Compaction finished, but the harness reported no result.', variant: 'warning' };
  }

  const saved =
    outcome.tokensBefore !== undefined && outcome.tokensAfter !== undefined
      ? ` · ${formatTokens(outcome.tokensBefore)} → ${formatTokens(outcome.tokensAfter)}`
      : '';
  return { note: `Context compacted${saved}.`, variant: 'success' };
}

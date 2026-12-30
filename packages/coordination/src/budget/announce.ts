/**
 * Tell people, once, that a run reached its limit or that a limit cannot be fully
 * enforced: a `run.budget` journal event and a note in the run's mail.
 */
import type { JournalService } from '../journal.ts';
import type { ParticipantId } from '../types.ts';
import type { BudgetLedger } from './ledger.ts';
import {
  BUDGET_DIMENSIONS,
  type BudgetDimension,
  type BudgetDimensionStatus,
  DIMENSION_SPECS,
  describeSpend,
} from './status.ts';

type Announcement = 'exhausted' | 'unenforced';

function announcementText(
  kind: Announcement,
  dimension: BudgetDimension,
  entry: BudgetDimensionStatus,
): string {
  if (kind === 'exhausted') {
    return `Run budget reached: ${describeSpend(dimension, entry)} spent. No new agents or turns will start in this run. Turns already running finish, queued work stays queued and finished work is kept. Only an operator can raise the budget.`;
  }
  const verdict = entry.enforcement === 'unenforceable' ? 'cannot be enforced' : 'is only partly enforced';
  return `The ${DIMENSION_SPECS[dimension].label} budget of this run ${verdict}: ${entry.reasons.join('; ')}. The recorded spend (${describeSpend(dimension, entry)}) is a lower bound.`;
}

/** Record what is about to be announced; returns what had not been yet. */
function claim(
  ledger: BudgetLedger,
  rootId: ParticipantId,
  dimension: BudgetDimension,
  entry: BudgetDimensionStatus,
): Announcement[] {
  const limited = entry.limit !== null;
  const exhausted = entry.exhausted && entry.limit !== null ? entry.limit : undefined;
  const unenforced = limited && entry.enforcement !== 'enforced' ? entry.enforcement : undefined;
  return ledger.update(rootId, (record) => {
    const { announced } = record;
    const changed = {
      exhausted: exhausted !== announced.exhausted[dimension],
      unenforced: unenforced !== announced.unenforced[dimension],
    };
    if (!changed.exhausted && !changed.unenforced) return [record, []];
    const fresh: Announcement[] = [];
    if (changed.exhausted && exhausted !== undefined) fresh.push('exhausted');
    if (changed.unenforced && unenforced !== undefined) fresh.push('unenforced');
    const next = {
      exhausted: { ...announced.exhausted, [dimension]: exhausted },
      unenforced: { ...announced.unenforced, [dimension]: unenforced },
    };
    return [{ ...record, announced: next }, fresh];
  });
}

export interface AnnounceDeps {
  readonly ledger: BudgetLedger;
  readonly journal: JournalService;
  /** Leave a note in the run's mail without waking anyone. */
  readonly notify: (rootId: ParticipantId, body: string) => Promise<void>;
}

export async function announceRunBudget(deps: AnnounceDeps, rootId: ParticipantId): Promise<void> {
  const current = deps.ledger.status(rootId);
  for (const dimension of BUDGET_DIMENSIONS) {
    const entry = current[dimension];
    for (const kind of claim(deps.ledger, rootId, dimension, entry)) {
      const message = announcementText(kind, dimension, entry);
      await deps.journal.append({
        type: 'run.budget',
        rootId,
        subjectId: rootId,
        data: { runId: rootId, status: kind, dimension, ...entry, message },
      });
      await deps.notify(rootId, message);
    }
  }
}

/**
 * MODELED — mirrors the debounced-wakeup scheduling/flush state machine in
 * `packages/coordination/src/parent-wake.ts` (`createParentWake`: buffer
 * coalescing, ask/lifecycle items, observed event-seq dedupe with mark
 * consumption, message `stillRelevant` staleness filter, target
 * session/terminal/suppression guards, a stand-in seat for an empty coordinator,
 * results held while that seat is mid-turn, one prompt per flush, bounded buffers).
 * Direct import is blocked: `parent-wake.ts` imports `effect`, whose bundled
 * sources exceed TLA-ts's program-size limit, and Effect timers/fibers cannot
 * advance inside TLA-ts's synchronous model runtime, so the decision rules are
 * replicated with small bounds;
 * `buildCoordMessageWakePrompt`/`hasActiveChildren` formatting is verified
 * DIRECTLY in `parent-wake-format.tla.ts`.
 *
 * State: `preset` (`coordinator|opened_run|worker_explicit_no_child|worker_explicit_child|cancelled_target|no_session`), `busy`,
 * `messageStatus` (`pending|delivered|answered|expired`), `observed` (event-seq
 * 1 marked), `seq1Item` (`none|ask|lifecycle`), `plainAsk` 0..2, `plainLife`
 * 0..2 (total buffered items <=2), `prompts` 0..2, `closed`, `lastOutcome`.
 * Actions: `configurePreset`, `wakeNonAsk`, `wakeAsk`, `wakeLifecycle`,
 * `reannounceWithSeq`, `markObserved`, `setMessageStatus`, `setBusy`, `flush`,
 * `closeService`. `opened_run` is a sessionless coordinator heard by the chat that
 * opened its run; `wakeLifecycle` stands for results.
 * Bounds: <=2 buffered items (source unbounded), <=2 prompts, 6 target
 * presets, 4 message statuses.
 * `wakeAsk` is mail, so an observed one is buffered and released at flush;
 * `wakeLifecycle` with a sequence is a bare line and is dropped when observed.
 * Properties: buffers/prompts bounded; ask guidance suppression is honored at
 * both schedule and flush; observed event items never prompt and consume the
 * mark; stale (answered/expired) asks never prompt; closed schedules nothing
 * and flush clears buffer even when suppressed; stale-ask-only flush empties
 * with unchanged prompt count; a busy recipient is never prompted with a result,
 * which stays buffered until a later flush or until it is read.
 * Exclusions: Effect clock/fibers/timers/debounce delay, console warnings,
 * prompt fiber cancellation on close, observed window eviction past 256,
 * dirijen missing (equivalent no-schedule branch), multiple targets,
 * duplicate-eventSeq items in one buffer, exact prompt string (format model).
 * @covers packages/coordination/src/parent-wake.ts
 */
import { TLA } from 'tla-ts';

type Preset =
  | 'coordinator'
  | 'opened_run'
  | 'worker_explicit_no_child'
  | 'worker_explicit_child'
  | 'cancelled_target'
  | 'no_session';
type MessageStatus = 'pending' | 'delivered' | 'answered' | 'expired';
type Seq1Item = 'none' | 'ask' | 'lifecycle';
type PState = 'queued' | 'running' | 'waiting' | 'blocked' | 'completed' | 'failed' | 'cancelled';
type Outcome =
  | 'none'
  | 'scheduled_ask'
  | 'scheduled_lifecycle'
  | 'suppressed'
  | 'observed_dropped'
  | 'not_ask'
  | 'blocked_closed_or_session'
  | 'buffer_full'
  | 'flush_ask'
  | 'flush_lifecycle'
  | 'flush_suppressed'
  | 'flush_held'
  | 'flush_empty'
  | 'flush_no_session'
  | 'flush_terminal'
  | 'closed';

let preset: Preset = 'coordinator';
let messageStatus: MessageStatus = 'pending';
let observed = false;
let seq1Item: Seq1Item = 'none';
let plainAsk: 0 | 1 | 2 = 0;
let plainLife: 0 | 1 | 2 = 0;
let prompts: 0 | 1 | 2 = 0;
let closed = false;
let busy = false;
let lastOutcome: Outcome = 'none';

const sessionPresent = (p: Preset): boolean => p !== 'no_session';
const targetState = (p: Preset): PState => {
  if (p === 'cancelled_target') return 'cancelled';
  if (p === 'no_session') return 'running';
  return 'waiting';
};
const reportSource = (p: Preset): 'explicit_cli' | undefined =>
  p === 'worker_explicit_no_child' || p === 'worker_explicit_child' ? 'explicit_cli' : undefined;
const targetRole = (p: Preset): string =>
  p === 'coordinator' || p === 'opened_run' ? 'coordinator' : 'worker';
const hasActiveKids = (p: Preset): boolean => p === 'worker_explicit_child';

const suppressesAskGuidance = (p: Preset): boolean => {
  if (targetState(p) === 'cancelled' || targetState(p) === 'failed') return true;
  return targetRole(p) !== 'coordinator' && reportSource(p) === 'explicit_cli' && !hasActiveKids(p);
};

const itemTotal = (): number => (seq1Item === 'none' ? 0 : 1) + plainAsk + plainLife;

const messageStillRelevant = (status: MessageStatus): boolean =>
  status === 'pending' || status === 'delivered';

const clearBuffer = (): void => {
  seq1Item = 'none';
  plainAsk = 0;
  plainLife = 0;
};

export const configurePreset = (next: Preset) => {
  preset = next;
  messageStatus = 'pending';
  observed = false;
  clearBuffer();
  prompts = 0;
  closed = false;
  busy = false;
  lastOutcome = 'none';
};

export const setBusy = (next: boolean) => {
  busy = next;
  lastOutcome = 'none';
};

export const wakeNonAsk = () => {
  lastOutcome = 'not_ask';
};

export const wakeAsk = (withObservedSeq: boolean) => {
  if (closed || !sessionPresent(preset)) {
    lastOutcome = 'blocked_closed_or_session';
    return;
  }
  if (suppressesAskGuidance(preset)) {
    lastOutcome = 'suppressed';
    return;
  }
  if (itemTotal() >= 2) {
    lastOutcome = 'buffer_full';
    return;
  }
  if (withObservedSeq) seq1Item = 'ask';
  else plainAsk = (plainAsk + 1) as 1 | 2;
  lastOutcome = 'scheduled_ask';
};

export const wakeLifecycle = (withObservedSeq: boolean) => {
  if (closed || !sessionPresent(preset)) {
    lastOutcome = 'blocked_closed_or_session';
    return;
  }
  if (withObservedSeq && observed) {
    lastOutcome = 'observed_dropped';
    return;
  }
  if (itemTotal() >= 2) {
    lastOutcome = 'buffer_full';
    return;
  }
  if (withObservedSeq) seq1Item = 'lifecycle';
  else plainLife = (plainLife + 1) as 1 | 2;
  lastOutcome = 'scheduled_lifecycle';
};

/** The same mail announced again, now with its journal sequence (report, then settlement). */
export const reannounceWithSeq = () => {
  if (closed || plainLife === 0 || seq1Item !== 'none') return;
  plainLife = (plainLife - 1) as 0 | 1;
  seq1Item = 'lifecycle';
  lastOutcome = 'none';
};

export const markObserved = () => {
  observed = true;
  lastOutcome = 'none';
};

export const setMessageStatus = (next: MessageStatus) => {
  messageStatus = next;
  lastOutcome = 'none';
};

export const flush = () => {
  if (closed) {
    lastOutcome = 'closed';
    return;
  }
  if (itemTotal() === 0) return;
  const bufferedSeq1: Seq1Item = seq1Item;
  const bufferedAsk = plainAsk;
  const bufferedLife = plainLife;
  clearBuffer();
  const observedDropsSeq1 = bufferedSeq1 !== 'none' && observed;
  if (observedDropsSeq1) observed = false;
  let remainingAsk = bufferedAsk + (bufferedSeq1 === 'ask' ? 1 : 0);
  let remainingLife = bufferedLife + (bufferedSeq1 === 'lifecycle' ? 1 : 0);
  if (observedDropsSeq1) {
    if (bufferedSeq1 === 'ask') remainingAsk -= 1;
    else remainingLife -= 1;
  }
  if (!messageStillRelevant(messageStatus)) remainingAsk = 0;
  if (remainingAsk + remainingLife === 0) {
    lastOutcome = 'flush_empty';
    return;
  }
  if (!sessionPresent(preset)) {
    lastOutcome = 'flush_no_session';
    return;
  }
  if (targetState(preset) === 'cancelled' || targetState(preset) === 'failed') {
    lastOutcome = 'flush_terminal';
    return;
  }
  let visibleAsk = remainingAsk;
  let visibleLife = remainingLife;
  if (visibleAsk > 0 && suppressesAskGuidance(preset)) visibleAsk = 0;
  if (visibleAsk + visibleLife === 0) {
    lastOutcome = 'flush_suppressed';
    return;
  }
  if (busy && visibleLife > 0) {
    // Put the results back, keeping the sequence that lets a later read drop them.
    if (bufferedSeq1 === 'lifecycle' && !observedDropsSeq1) seq1Item = 'lifecycle';
    plainLife = bufferedLife;
    visibleLife = 0;
    if (visibleAsk === 0) {
      lastOutcome = 'flush_held';
      return;
    }
  }
  if (prompts < 2) prompts = (prompts + 1) as 1 | 2;
  lastOutcome = visibleAsk > 0 ? 'flush_ask' : 'flush_lifecycle';
};

const isFlushOutcome = (outcome: Outcome): boolean =>
  outcome === 'flush_ask' ||
  outcome === 'flush_lifecycle' ||
  outcome === 'flush_suppressed' ||
  outcome === 'flush_held' ||
  outcome === 'flush_empty' ||
  outcome === 'flush_no_session' ||
  outcome === 'flush_terminal';

export const closeService = () => {
  if (closed) return;
  closed = true;
  clearBuffer();
  lastOutcome = 'closed';
};

export const bufferBounded = () => itemTotal() <= 2 && prompts <= 2;

export const observedAskNeverPrompts = () => lastOutcome !== 'flush_ask' || seq1Item !== 'ask' || !observed;

export const suppressedGuidanceNeverPromptsAsk = () =>
  lastOutcome !== 'flush_ask' || !suppressesAskGuidance(preset);

export const staleAsksNeverPrompt = () => lastOutcome !== 'flush_ask' || messageStillRelevant(messageStatus);

export const closedNeverSchedules = () =>
  closed
    ? lastOutcome !== 'scheduled_ask' &&
      lastOutcome !== 'scheduled_lifecycle' &&
      lastOutcome !== 'flush_ask' &&
      lastOutcome !== 'flush_lifecycle'
    : true;

/** A flush takes everything it sends; only a busy recipient's results stay behind. */
export const flushConsumesBuffer = () => {
  if (!isFlushOutcome(lastOutcome)) return true;
  if (!busy) return itemTotal() === 0;
  return plainAsk === 0 && seq1Item !== 'ask';
};

export const busyRecipientGetsNoResult = () => !busy || lastOutcome !== 'flush_lifecycle';

export const heldResultsSurviveUnreadFlush = TLA.always(
  (before: { busy: boolean; observed: boolean; plainLife: number; preset: Preset; closed: boolean }) => {
    if (lastOutcome !== 'flush_held' || !before.busy) return true;
    return plainLife === before.plainLife;
  },
);

export const observedItemNeverPromptsAndMarkConsumed = TLA.always(
  (before: { observed: boolean; seq1Item: Seq1Item; itemTotal: number }) => {
    if (
      before.seq1Item === 'none' ||
      !before.observed ||
      before.itemTotal === 0 ||
      !isFlushOutcome(lastOutcome)
    ) {
      return true;
    }
    if (observed) return false;
    if (seq1Item === before.seq1Item && lastOutcome === 'flush_held') return false;
    if (before.seq1Item === 'ask' && before.itemTotal === 1) {
      return lastOutcome !== 'flush_ask';
    }
    return true;
  },
);

export const staleAskOnlyFlushEmpties = TLA.always(
  (before: {
    messageStatus: MessageStatus;
    plainAsk: number;
    plainLife: number;
    seq1Item: Seq1Item;
    prompts: 0 | 1 | 2;
  }) => {
    if (!isFlushOutcome(lastOutcome)) return true;
    const onlyAsk =
      before.plainLife === 0 &&
      (before.seq1Item === 'none' || before.seq1Item === 'ask') &&
      before.plainAsk + (before.seq1Item === 'ask' ? 1 : 0) > 0;
    if (!onlyAsk || messageStillRelevant(before.messageStatus)) return true;
    return lastOutcome === 'flush_empty' && prompts === before.prompts;
  },
);

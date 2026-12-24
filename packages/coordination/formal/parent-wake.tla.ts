/**
 * MODELED — mirrors the debounced-wakeup scheduling/flush state machine in
 * `packages/coordination/src/parent-wake.ts` (`createParentWake`: buffer
 * coalescing, ask/lifecycle items, observed event-seq dedupe with mark
 * consumption, message `stillRelevant` staleness filter, target
 * session/terminal/suppression guards, one prompt per flush, bounded buffers).
 * Direct import is blocked: `parent-wake.ts` imports `effect`, whose bundled
 * sources exceed TLA-ts's program-size limit, and Effect timers/fibers cannot
 * advance inside TLA-ts's synchronous model runtime, so the decision rules are
 * replicated with small bounds;
 * `buildCoordMessageWakePrompt`/`hasActiveChildren` formatting is verified
 * DIRECTLY in `parent-wake-format.tla.ts`.
 *
 * State: `preset` (`coordinator|worker_explicit_no_child|worker_explicit_child|cancelled_target|no_session`),
 * `messageStatus` (`pending|delivered|answered|expired`), `observed` (event-seq
 * 1 marked), `seq1Item` (`none|ask|lifecycle`), `plainAsk` 0..2, `plainLife`
 * 0..2 (total buffered items <=2), `prompts` 0..2, `closed`, `lastOutcome`.
 * Actions: `configurePreset`, `wakeNonAsk`, `wakeAsk`, `wakeLifecycle`,
 * `markObserved`, `setMessageStatus`, `flush`, `closeService`.
 * Bounds: <=2 buffered items (source unbounded), <=2 prompts, 5 target
 * presets, 4 message statuses.
 * Properties: buffers/prompts bounded; ask guidance suppression is honored at
 * both schedule and flush; observed event items never prompt and consume the
 * mark; stale (answered/expired) asks never prompt; closed schedules nothing
 * and flush clears buffer even when suppressed; stale-ask-only flush empties
 * with unchanged prompt count.
 * Exclusions: Effect clock/fibers/timers/debounce delay, console warnings,
 * prompt fiber cancellation on close, observed window eviction past 256,
 * dirijen missing (equivalent no-schedule branch), multiple targets,
 * duplicate-eventSeq items in one buffer, exact prompt string (format model).
 * @covers packages/coordination/src/parent-wake.ts
 */
type Preset =
  | 'coordinator'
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
let lastOutcome: Outcome = 'none';

const sessionPresent = (p: Preset): boolean => p !== 'no_session';
const targetState = (p: Preset): PState => {
  if (p === 'cancelled_target') return 'cancelled';
  if (p === 'no_session') return 'running';
  return 'waiting';
};
const reportSource = (p: Preset): 'explicit_cli' | undefined =>
  p === 'worker_explicit_no_child' || p === 'worker_explicit_child' ? 'explicit_cli' : undefined;
const targetRole = (p: Preset): string => (p === 'coordinator' ? 'coordinator' : 'worker');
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
  if (withObservedSeq && observed) {
    lastOutcome = 'observed_dropped';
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
  const visibleLife = remainingLife;
  if (visibleAsk > 0 && suppressesAskGuidance(preset)) visibleAsk = 0;
  if (visibleAsk + visibleLife === 0) {
    lastOutcome = 'flush_suppressed';
    return;
  }
  if (prompts < 2) prompts = (prompts + 1) as 1 | 2;
  lastOutcome = visibleAsk > 0 ? 'flush_ask' : 'flush_lifecycle';
};

const isFlushOutcome = (outcome: Outcome): boolean =>
  outcome === 'flush_ask' ||
  outcome === 'flush_lifecycle' ||
  outcome === 'flush_suppressed' ||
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

export const flushConsumesBuffer = () =>
  lastOutcome === 'flush_ask' ||
  lastOutcome === 'flush_lifecycle' ||
  lastOutcome === 'flush_suppressed' ||
  lastOutcome === 'flush_empty' ||
  lastOutcome === 'flush_no_session' ||
  lastOutcome === 'flush_terminal'
    ? itemTotal() === 0
    : true;

/** @always */
export const observedItemNeverPromptsAndMarkConsumed = (before: {
  observed: boolean;
  seq1Item: Seq1Item;
  itemTotal: number;
}) => {
  if (
    before.seq1Item === 'none' ||
    !before.observed ||
    before.itemTotal === 0 ||
    !isFlushOutcome(lastOutcome)
  ) {
    return true;
  }
  if (observed) return false;
  if (before.seq1Item === 'ask' && before.itemTotal === 1) {
    return lastOutcome !== 'flush_ask';
  }
  return true;
};

/** @always */
export const staleAskOnlyFlushEmpties = (before: {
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
};

/**
 * MODELED — mirrors the per-turn event channel routing and turn-state machine
 * in `packages/adapter-pi/src/pi-session.ts`, `pi-event-channel.ts`
 * (`activeChannel`, `idleQueue`, open/cancel/finish, publishing), and
 * `pi-turn-state.ts` (`admitRecord` stale-abort fence + `armStaleTurnOnInterrupt`,
 * `beginTurn`/`noteTurnEvent` settlement), plus `send`'s per-turn queue. The
 * module imports `@dirijen/harness-kit`/`Effect`/process transport whose Node
 * built-ins TLA-ts cannot load, so the routing state machine is replicated
 * here.
 *
 * State: `g1`/`g2` generator lifecycles (`stopped|open|cancelled|finished`),
 * `activeChannel` (`none|t1|t2`), the active channel's `started`/`settled`
 * flags, `discardStaleTurn`, `t1Outcome`, `t2Started`, `t2TextCount`,
 * `t2Completion`, `staleEventsDropped`.
 * Bounds: two turns; literal lifecycles, completion outcomes, and event counts
 * 0..1. No constraints or symmetry reductions.
 * Properties: at most one active channel and it matches the open generator;
 * cancelling turn 1 detaches the old channel immediately, yet old generator
 * exit never clears a newer turn 2 channel; the stale abort fence drops both
 * trailing frames and the aborted turn's late `agent_settled`, so turn 2 is
 * never completed or cancelled before its own `agent_start`; a fresh
 * `agent_start` clears the fence and is delivered; turn 2 text and completion
 * only come from its own events; a normally settled turn 1 does not arm the
 * stale fence; cancelled turn 1 does not block starting turn 2.
 *
 * Exclusions: real RPC/stdio I/O, JSON event translation
 * (`events.tla.ts`), usage/stop-reason mapping, attention/UI requests,
 * shell/compact channels, process exit (`session-exit.tla.ts`), exact queue
 * waiter wakeups (the cancellation close is abstracted to `cancelled`).
 */
import { TLA } from 'tla-ts';

type GeneratorState = 'stopped' | 'open' | 'cancelled' | 'finished';
type ActiveChannel = 'none' | 't1' | 't2';
type T1Outcome = 'none' | 'cancelled' | 'end_turn';
type T2Completion = 'none' | 'end_turn' | 'stale_cancelled';

let g1: GeneratorState = 'stopped';
let g2: GeneratorState = 'stopped';
let activeChannel: ActiveChannel = 'none';
let channelStarted = false;
let channelSettled = false;
let discardStaleTurn = false;
let t1Outcome: T1Outcome = 'none';
let t2Started = false;
let t2TextCount: 0 | 1 = 0;
let t2Completion: T2Completion = 'none';
let staleEventsDropped: 0 | 1 = 0;

export const startTurn1 = () => {
  if (g1 !== 'stopped' || g2 !== 'stopped' || activeChannel !== 'none') return;
  g1 = 'open';
  activeChannel = 't1';
  channelStarted = false;
  channelSettled = false;
  discardStaleTurn = false;
  t1Outcome = 'none';
};

export const turn1AgentStart = () => {
  if (g1 !== 'open' || activeChannel !== 't1' || channelStarted) return;
  channelStarted = true;
};

export const turn1Settles = () => {
  if (g1 !== 'open' || activeChannel !== 't1' || !channelStarted || channelSettled) return;
  channelSettled = true;
};

export const turn1Finishes = () => {
  if (g1 !== 'open' || activeChannel !== 't1' || !channelSettled) return;
  g1 = 'finished';
  activeChannel = 'none';
  channelStarted = false;
  channelSettled = false;
  t1Outcome = 'end_turn';
};

export const interruptTurn1 = () => {
  if (g1 !== 'open' || activeChannel !== 't1') return;
  if (!channelSettled) discardStaleTurn = true;
  g1 = 'cancelled';
  activeChannel = 'none';
  channelStarted = false;
  channelSettled = false;
  t1Outcome = 'cancelled';
};

export const oldGeneratorExits = () => {
  if (g1 !== 'cancelled') return;
  g1 = 'finished';
};

export const staleTrailingDropped = () => {
  if (!discardStaleTurn) return;
  staleEventsDropped = 1;
};

export const staleAbortSettles = () => {
  if (!discardStaleTurn) return;
  discardStaleTurn = false;
  staleEventsDropped = 1;
};

export const startTurn2 = () => {
  if (g2 !== 'stopped' || activeChannel !== 'none') return;
  if (g1 !== 'cancelled' && g1 !== 'finished') return;
  if (t1Outcome === 'none') return;
  g2 = 'open';
  activeChannel = 't2';
  channelStarted = false;
  channelSettled = false;
};

export const turn2AgentStart = () => {
  if (g2 !== 'open' || activeChannel !== 't2' || channelStarted) return;
  if (discardStaleTurn) {
    discardStaleTurn = false;
    staleEventsDropped = 1;
  }
  channelStarted = true;
  t2Started = true;
};

export const turn2Text = () => {
  if (g2 !== 'open' || activeChannel !== 't2' || !channelStarted || channelSettled) return;
  if (t2TextCount >= 1) return;
  t2TextCount = 1;
};

export const turn2Settles = () => {
  if (g2 !== 'open' || activeChannel !== 't2' || !channelStarted || channelSettled) return;
  channelSettled = true;
  t2Completion = 'end_turn';
};

export const turn2Finishes = () => {
  if (g2 !== 'open' || activeChannel !== 't2' || !channelSettled) return;
  g2 = 'finished';
  activeChannel = 'none';
  channelStarted = false;
  channelSettled = false;
};

export const activeChannelMatchesOpenGenerator = () => {
  if (activeChannel === 't1') return g1 === 'open' && g2 === 'stopped';
  if (activeChannel === 't2') return g2 === 'open';
  return g1 !== 'open' && g2 !== 'open';
};

export const staleFenceBlocksNextTurnDelivery = () =>
  !discardStaleTurn || (t2Completion === 'none' && t2TextCount === 0);

export const staleSettlementNeverCompletesNextTurn = () => t2Completion !== 'stale_cancelled';

export const droppedStaleEventsDoNotSettleNextTurn = () =>
  staleEventsDropped !== 1 || t2Completion === 'none' || t2Started;

export const nextTurnCompletionRequiresOwnStart = () =>
  t2Completion === 'none' || (t2Started && t2Completion === 'end_turn');

export const nextTurnTextRequiresOwnStart = () => t2TextCount === 0 || t2Started;

export const settledTurn1DoesNotArmStaleFence = () =>
  g1 !== 'finished' || t1Outcome !== 'end_turn' || !discardStaleTurn;

export const cancelledTurn1IsDetached = () =>
  t1Outcome !== 'cancelled' || (g1 !== 'open' && activeChannel !== 't1');

export const completedChannelsStayCompleted = TLA.always(
  (before: { g1: GeneratorState; g2: GeneratorState }) => {
    if (before.g1 === 'finished' && g1 !== 'finished') return false;
    if (before.g1 === 'cancelled' && g1 !== 'cancelled' && g1 !== 'finished') return false;
    if (before.g2 === 'finished' && g2 !== 'finished') return false;
    if (before.g2 === 'cancelled' && g2 !== 'cancelled' && g2 !== 'finished') return false;
    return true;
  },
);

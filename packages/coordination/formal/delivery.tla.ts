/**
 * DIRECT — exercises `packages/coordination/src/policy/delivery.ts`
 * (`canAdvanceDelivery`, `nextAttemptDelayMs`, `shouldWake`, `MAX_DELIVERY_ATTEMPTS`).
 *
 * State: one tracked message (`state`, `attempts`, `sends`, `restarts`) and a probe
 * message kind for the wake-policy oracle.
 * Bounds: 4 delivery states; attempts <= 3 (the production ceiling); at most 2 restarts;
 * 7 message kinds.
 * Exclusions: SQL storage, the debounce timer, real prompts, and the recipient's turn.
 *
 * Properties: a message is never sent after it is `delivered` or `undeliverable`;
 * failures are counted and bounded; a restart replays without spending an attempt, so
 * an interrupted send is never lost; only the documented kinds wake their recipient.
 */
import {
  canAdvanceDelivery,
  MAX_DELIVERY_ATTEMPTS,
  nextAttemptDelayMs,
  shouldWake,
} from '../src/policy/delivery.ts';
import type { DeliveryState, MessageKind } from '../src/types.ts';

let state: DeliveryState = 'pending';
let attempts = 0;
let sends = 0;
let restarts = 0;
let backingOff = false;
let settled: DeliveryState | null = null;
let probe: MessageKind = 'question';

const advance = (next: DeliveryState): boolean => {
  if (!canAdvanceDelivery(state, next)) return false;
  state = next;
  if (next === 'delivered' || next === 'undeliverable') {
    settled = next;
    // Production clears `next_attempt_at` when a message is delivered.
    backingOff = false;
  }
  return true;
};

export const claim = () => {
  if (state !== 'pending' || backingOff) return;
  if (advance('sending')) sends += 1;
};

export const succeed = () => {
  if (state === 'sending') advance('delivered');
};

export const fail = () => {
  if (state !== 'sending') return;
  attempts += 1;
  if (nextAttemptDelayMs(attempts) === null) {
    advance('undeliverable');
    return;
  }
  advance('pending');
  backingOff = true;
};

export const backoffElapsed = () => {
  backingOff = false;
};

/** Boot recovery: an interrupted send becomes pending again and does not count as a failure. */
export const restart = () => {
  if (state !== 'sending' || restarts >= 2) return;
  restarts += 1;
  advance('pending');
};

/** The recipient read the message through a blocking call, which delivers it. */
export const readByRecipient = () => {
  if (state === 'pending' || state === 'sending') advance('delivered');
};

export const probeKind = (kind: MessageKind) => {
  probe = kind;
};

export const attemptsBounded = () => attempts <= MAX_DELIVERY_ATTEMPTS;

export const settledIsFinal = () => settled === null || state === settled;

/** Every send is either the first, a retry after a counted failure, or a replay after a restart. */
export const noUncountedSends = () => sends <= attempts + restarts + 1;

export const backoffOnlyWhilePending = () => !backingOff || state === 'pending';

/** A message that ran out of attempts is undeliverable, never silently pending. */
export const spentAttemptsAreUndeliverable = () => attempts < MAX_DELIVERY_ATTEMPTS || state !== 'pending';

const WAKING: ReadonlySet<MessageKind> = new Set([
  'question',
  'escalation',
  'answer',
  'instruction',
  'report',
]);
export const wakePolicyMatchesOracle = () => shouldWake(probe) === WAKING.has(probe);
export const lifecycleNoticeWakes = () => shouldWake('notice', { lifecycle: true }) === true;
export const inboxOnlyNeverWakes = () => shouldWake(probe, { inboxOnly: true }) === false;

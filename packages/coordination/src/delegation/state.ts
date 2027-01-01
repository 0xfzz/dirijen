/**
 * The delegation lifecycle as data, and the pure rule that decides what happens
 * next from what the target session looks like. Kept free of I/O so the live
 * path and restart recovery are one code path that can be model-checked.
 */

import type { DelegationEvent, DelegationState, DelegationTargetSnapshot } from './types.ts';

export const DELEGATION_TRANSITIONS: Readonly<
  Record<DelegationState, Readonly<Partial<Record<DelegationEvent, DelegationState>>>>
> = {
  planned: { handOver: 'submitted', cancel: 'canceled' },
  submitted: { start: 'working', reject: 'rejected', cancel: 'canceled' },
  working: { block: 'input_required', complete: 'completed', fail: 'failed', cancel: 'canceled' },
  // A turn can also end while its question is still on screen (denied or expired).
  input_required: { resume: 'working', complete: 'completed', fail: 'failed', cancel: 'canceled' },
  completed: {},
  failed: {},
  canceled: {},
  rejected: {},
};

export const OPEN_DELEGATION_STATES: readonly DelegationState[] = [
  'planned',
  'submitted',
  'working',
  'input_required',
];

/** Outcomes the source chat is told about; a cancel is the person's own action. */
export const REPORTABLE_DELEGATION_STATES: readonly DelegationState[] = ['completed', 'failed', 'rejected'];

export function isOpenDelegation(state: DelegationState): boolean {
  return OPEN_DELEGATION_STATES.includes(state);
}

/** `null` when `event` does not apply in `state`. */
export function nextDelegationState(state: DelegationState, event: DelegationEvent): DelegationState | null {
  return DELEGATION_TRANSITIONS[state][event] ?? null;
}

/** What the target's history says about the turn doing the task. */
export interface DelegationTurnView {
  /** The turn reported completion. */
  readonly done: boolean;
  readonly stopReason: string | null;
  /** Last fatal error the turn reported. */
  readonly error: string | null;
  /** The turn's final answer. */
  readonly reply: string;
  /** A later turn was submitted on the same session. */
  readonly followUpTurnId: string | null;
}

export type DelegationStep =
  | { readonly kind: 'none' }
  | { readonly kind: 'send' }
  | { readonly kind: 'start'; readonly turnId: string }
  | { readonly kind: 'block' }
  | { readonly kind: 'resume'; readonly turnId?: string }
  | { readonly kind: 'complete'; readonly reply: string }
  | { readonly kind: 'fail'; readonly error: string; readonly reply: string }
  | { readonly kind: 'reject'; readonly error: string };

const NONE: DelegationStep = { kind: 'none' };

export interface SubmittedView {
  readonly target: DelegationTargetSnapshot | null;
  /** A turn already carrying this task's request id (sent just before a crash). */
  readonly sentTurnId: string | null;
}

export function submittedStep({ target, sentTurnId }: SubmittedView): DelegationStep {
  if (sentTurnId !== null) return { kind: 'start', turnId: sentTurnId };
  if (target === null) return { kind: 'reject', error: 'The target chat no longer exists.' };
  if (target.archived) return { kind: 'reject', error: 'The target chat is archived.' };
  return target.running ? NONE : { kind: 'send' };
}

const STOP_FAILURES: Readonly<Record<string, string>> = {
  cancelled: 'The turn was interrupted.',
  error: 'The turn failed.',
  max_tokens: 'The answer was cut off (max_tokens).',
  max_turn_requests: 'The turn hit its request limit.',
  refusal: 'The model refused.',
};

function endedStep(turn: DelegationTurnView): DelegationStep {
  const failure = turn.error ?? (turn.stopReason === null ? undefined : STOP_FAILURES[turn.stopReason]);
  return failure === undefined
    ? { kind: 'complete', reply: turn.reply }
    : { kind: 'fail', error: failure, reply: turn.reply };
}

export function runningStep(
  state: 'working' | 'input_required',
  target: DelegationTargetSnapshot | null,
  turn: DelegationTurnView,
): DelegationStep {
  if (target === null) return { kind: 'fail', error: 'The target chat was deleted.', reply: turn.reply };
  if (turn.done) {
    // A turn-ending question: the answer arrives as the next turn.
    if (target.asking) return state === 'working' ? { kind: 'block' } : NONE;
    if (state === 'input_required' && turn.followUpTurnId !== null) {
      return { kind: 'resume', turnId: turn.followUpTurnId };
    }
    return endedStep(turn);
  }
  // One turn at a time: a later prompt or an idle session means this turn is over.
  if (turn.followUpTurnId !== null || !target.running) {
    return { kind: 'fail', error: turn.error ?? 'The turn ended without a result.', reply: turn.reply };
  }
  if (target.blocked) return state === 'working' ? { kind: 'block' } : NONE;
  return state === 'input_required' ? { kind: 'resume' } : NONE;
}

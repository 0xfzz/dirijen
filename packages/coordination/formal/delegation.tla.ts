/**
 * DIRECT — exercises `packages/coordination/src/delegation/state.ts`
 * (`submittedStep`, `runningStep`, `nextDelegationState`), the rules the service
 * applies on every session signal and again after a restart.
 *
 * State: the delegation's lifecycle state from the moment the chat is named
 * (`planned`), whether and how often it was handed over, what the target looks like (exists,
 * running, blocked, asking, archived), what its history says about the delegated
 * turn (done, stop reason, follow-up), whether the brief was sent, and how often
 * the source chat was told the outcome.
 * Bounds: one delegation; sends and reports counted to 2; three stop reasons.
 * The environment moves freely between looks, so every interleaving of turn end,
 * question, deletion, cancel and crash-before-record is covered.
 * Exclusions: SQL storage, the event stream, the per-target lane (one job at a
 * time, so one look is one action here), result text and hooks.
 *
 * Properties: nothing is sent before the hand-over, and a task is handed over at
 * most once; the brief is sent at most once, including across a crash between
 * send and record; a settled task never moves again; the source is told at most
 * once and never about its own cancel; no decided step is refused by the
 * lifecycle; a task completes only for a finished turn with nothing still asked.
 * @covers packages/coordination/src/delegation/state.ts
 */
import {
  type DelegationStep,
  nextDelegationState,
  OPEN_DELEGATION_STATES,
  REPORTABLE_DELEGATION_STATES,
  runningStep,
  submittedStep,
} from '../src/delegation/state.ts';
import type { DelegationEvent, DelegationState } from '../src/delegation/types.ts';

type Stop = 'end_turn' | 'cancelled' | 'refusal';

let state: DelegationState = 'planned';
let handOvers = 0;
let exists = true;
let running = false;
let blocked = false;
let asking = false;
let archived = false;
let done = false;
let stop: Stop = 'end_turn';
let followUp = false;
let sent = false;
let sends = 0;
let reports = 0;
let consumed = false;
let settled: DelegationState | null = null;
let refused = false;
let badCompletion = false;

const target = () => (exists ? { running, blocked, asking, archived, title: null } : null);

const EVENT_OF: Readonly<Record<Exclude<DelegationStep['kind'], 'none' | 'send'>, DelegationEvent>> = {
  start: 'start',
  block: 'block',
  resume: 'resume',
  complete: 'complete',
  fail: 'fail',
  reject: 'reject',
};

const apply = (event: DelegationEvent): void => {
  const next = nextDelegationState(state, event);
  if (next === null) {
    refused = true;
    return;
  }
  if (next === 'completed' && (!done || asking)) badCompletion = true;
  state = next;
  if (next === 'completed' || next === 'failed' || next === 'canceled' || next === 'rejected') {
    settled = next;
  }
};

/** A new turn replaces the delegated one in the history the next look reads. */
const adopt = (): void => {
  done = false;
  followUp = false;
};

/** The source agent writes the brief; a second call finds nothing waiting. */
export const handOver = () => {
  if (nextDelegationState(state, 'handOver') === null) return;
  if (handOvers < 2) handOvers += 1;
  apply('handOver');
};

/** One look by the service. `crash` stops it after the prompt and before the record. */
export const look = (crash: boolean) => {
  if (state === 'submitted') {
    const step = submittedStep({ target: target(), sentTurnId: sent ? 'turn_1' : null });
    if (step.kind === 'send') {
      if (sends < 2) sends += 1;
      sent = true;
      running = true;
      if (!crash) apply('start');
      return;
    }
    if (step.kind !== 'none') apply(EVENT_OF[step.kind]);
    return;
  }
  if (state !== 'working' && state !== 'input_required') return;
  const step = runningStep(state, target(), {
    done,
    stopReason: done ? stop : null,
    error: null,
    reply: '',
    followUpTurnId: followUp ? 'turn_2' : null,
  });
  if (step.kind === 'none' || step.kind === 'send') return;
  apply(EVENT_OF[step.kind]);
  if (step.kind === 'resume' && step.turnId !== undefined) adopt();
};

export const turnEnds = (reason: Stop, withQuestion: boolean) => {
  if (!sent || done) return;
  done = true;
  stop = reason;
  asking = withQuestion;
  running = false;
  blocked = false;
};

export const asks = () => {
  if (!running) return;
  blocked = true;
  asking = true;
};

export const answered = () => {
  blocked = false;
  asking = false;
};

export const userPrompts = () => {
  if (!exists || running) return;
  running = true;
  if (sent) followUp = true;
};

export const userTurnEnds = () => {
  running = false;
  blocked = false;
};

export const archive = () => {
  archived = true;
};

export const deleteTarget = () => {
  exists = false;
  running = false;
  blocked = false;
};

export const cancel = () => {
  if (!OPEN_DELEGATION_STATES.includes(state)) return;
  apply('cancel');
  consumed = true;
};

export const sourcePrompts = () => {
  if (consumed || !REPORTABLE_DELEGATION_STATES.includes(state)) return;
  consumed = true;
  if (reports < 2) reports += 1;
};

export const sentAtMostOnce = () => sends <= 1;

export const settledIsFinal = () => settled === null || state === settled;

export const toldAtMostOnce = () => reports <= 1;

export const cancelIsNeverReported = () => state !== 'canceled' || reports === 0;

export const everyDecidedStepApplies = () => !refused;

export const completionNeedsAFinishedTurn = () => !badCompletion;

export const nothingIsSentUnwritten = () => !sent || handOvers === 1;

export const handedOverAtMostOnce = () => handOvers <= 1;

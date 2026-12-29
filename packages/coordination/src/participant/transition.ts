/**
 * Table-driven finite state machine for P1 Participant lifecycle.
 */

import type { CoordStore } from '../store.ts';
import { CoordError, type Participant, type ParticipantId, type ParticipantState } from '../types.ts';

export const PARTICIPANT_TRANSITIONS: Readonly<Record<ParticipantState, readonly ParticipantState[]>> = {
  queued: ['running', 'failed', 'cancelled'],
  running: ['waiting', 'blocked', 'completed', 'failed', 'cancelled'],
  waiting: ['running', 'blocked', 'completed', 'failed', 'cancelled'],
  blocked: ['running', 'failed', 'cancelled'],
  completed: ['running', 'cancelled'],
  failed: ['running', 'cancelled'],
  cancelled: ['running'],
};

export function canTransitionParticipant(from: ParticipantState, to: ParticipantState): boolean {
  if (from === to) return !isTerminalParticipantState(from);
  return PARTICIPANT_TRANSITIONS[from].includes(to);
}

export function assertParticipantTransition(from: ParticipantState, to: ParticipantState): void {
  if (!canTransitionParticipant(from, to)) {
    throw new CoordError('INVALID_STATE', `illegal participant state transition ${from} -> ${to}`);
  }
}

export function isTerminalParticipantState(state: ParticipantState): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled';
}

export function isActiveSlotState(state: ParticipantState): boolean {
  return state === 'running' || state === 'blocked';
}

export function isRootCoordinator(
  participant: Pick<Participant, 'role' | 'parentId' | 'rootId' | 'id'>,
): boolean {
  return (
    participant.role === 'coordinator' &&
    participant.parentId === null &&
    participant.rootId === participant.id
  );
}

export function isActiveWorkerSlot(
  participant: Pick<Participant, 'role' | 'parentId' | 'rootId' | 'id' | 'state'>,
): boolean {
  return !isRootCoordinator(participant) && isActiveSlotState(participant.state);
}

export type ParticipantTransitionPatch = Partial<
  Omit<Participant, 'id' | 'address' | 'rootId' | 'createdAt' | 'state' | 'report' | 'reportSource' | 'error'>
> & {
  readonly report?: Participant['report'] | undefined;
  readonly reportSource?: Participant['reportSource'] | undefined;
  readonly error?: string | undefined;
  readonly clearTerminalMetadata?: boolean;
};

interface TransitionOptions {
  readonly skipIfTerminal?: boolean;
  readonly skipIfCancelled?: boolean;
  readonly throwIfMissing?: boolean;
}

type TransitionStore = Pick<CoordStore, 'transaction' | 'getParticipant' | 'putParticipant'>;

function participantForTransition(
  store: TransitionStore,
  id: ParticipantId,
  options: TransitionOptions | undefined,
): Participant | null {
  const current = store.getParticipant(id);
  if (current === null) {
    if (options?.throwIfMissing === true) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${id}'`);
    }
    return null;
  }
  if (options?.skipIfTerminal === true && isTerminalParticipantState(current.state)) return null;
  if (options?.skipIfCancelled === true && current.state === 'cancelled') return null;
  return current;
}

interface TransitionOutcome {
  readonly previous: Participant;
  readonly updated: Participant;
}

function prepareParticipantTransition(
  current: Participant,
  nextState: ParticipantState,
  transform: ((current: Participant) => ParticipantTransitionPatch | null) | undefined,
): TransitionOutcome | null {
  assertParticipantTransition(current.state, nextState);
  const patch = transform !== undefined ? transform(current) : {};
  if (patch === null) return null;

  const { clearTerminalMetadata, report, reportSource, error, ...restPatch } = patch;
  const { report: prevReport, reportSource: prevReportSource, error: prevError, ...baseCurrent } = current;
  const nextReport = clearTerminalMetadata === true ? undefined : (report ?? prevReport);
  const nextReportSource = clearTerminalMetadata === true ? undefined : (reportSource ?? prevReportSource);
  const nextError = clearTerminalMetadata === true ? undefined : (error ?? prevError);

  const updated: Participant = {
    ...baseCurrent,
    ...restPatch,
    state: nextState,
    ...(nextReport !== undefined ? { report: nextReport } : {}),
    ...(nextReportSource !== undefined ? { reportSource: nextReportSource } : {}),
    ...(nextError !== undefined ? { error: nextError } : {}),
  };
  return { previous: current, updated };
}

/**
 * Atomically re-reads `id` inside a store transaction, validates the FSM
 * transition, and writes the merged row. Returns `null` when missing or skipped
 * via `skipIfTerminal` / `skipIfCancelled` / transform returning `null`.
 */
export function transitionParticipant(
  store: Pick<CoordStore, 'transaction' | 'getParticipant' | 'putParticipant'>,
  id: ParticipantId,
  nextState: ParticipantState,
  transform?: (current: Participant) => ParticipantTransitionPatch | null,
  options?: {
    readonly skipIfTerminal?: boolean;
    readonly skipIfCancelled?: boolean;
    readonly throwIfMissing?: boolean;
  },
): { readonly previous: Participant; readonly updated: Participant } | null {
  return store.transaction(() => {
    const current = participantForTransition(store, id, options);
    if (current === null) return null;
    const result = prepareParticipantTransition(current, nextState, transform);
    if (result !== null) store.putParticipant(result.updated);
    return result;
  });
}

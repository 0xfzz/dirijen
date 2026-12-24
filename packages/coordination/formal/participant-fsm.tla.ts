/**
 * DIRECT — exercises `packages/coordination/src/participant-fsm.ts`
 * (`canTransitionParticipant`, `isTerminalParticipantState`,
 * `isActiveWorkerSlot`, `isRootCoordinator`).
 *
 * State: `root`, `w1`, `w2` participants; `probe` explores the transition table.
 * Bounds: 3 actors; 7 participant states; 1 active worker slot (`maxConcurrent=1`).
 * No constraints or symmetry reductions.
 * Exclusions: SQL storage, lease issuance, workspace cleanup, async dispatch.
 */
import {
  canTransitionParticipant,
  isActiveWorkerSlot,
  isRootCoordinator,
  isTerminalParticipantState,
} from '../src/participant-fsm.ts';
import type { ParticipantId, ParticipantState } from '../src/types.ts';

type WorkerId = 'w1' | 'w2';
type Role = 'coordinator' | 'worker';
type TerminalState = 'completed' | 'failed' | 'cancelled';

interface Actor {
  id: ParticipantId;
  rootId: ParticipantId;
  parentId: ParticipantId | null;
  role: Role;
  state: ParticipantState;
}

const ROOT_ID = 'root' as ParticipantId;
const W1_ID = 'w1' as ParticipantId;
const W2_ID = 'w2' as ParticipantId;

const root: Actor = {
  id: ROOT_ID,
  rootId: ROOT_ID,
  parentId: null,
  role: 'coordinator',
  state: 'waiting',
};
let w1: Actor = {
  id: W1_ID,
  rootId: ROOT_ID,
  parentId: ROOT_ID,
  role: 'worker',
  state: 'queued',
};
let w2: Actor = {
  id: W2_ID,
  rootId: ROOT_ID,
  parentId: ROOT_ID,
  role: 'worker',
  state: 'queued',
};
let probe: ParticipantState = 'queued';

const worker = (id: WorkerId): Actor => (id === 'w1' ? w1 : w2);
const putWorker = (next: Actor): void => {
  if (next.id === W1_ID) w1 = next;
  else w2 = next;
};
const activeCount = () =>
  (isActiveWorkerSlot(root) ? 1 : 0) + (isActiveWorkerSlot(w1) ? 1 : 0) + (isActiveWorkerSlot(w2) ? 1 : 0);
const moveWorker = (id: WorkerId, next: ParticipantState): boolean => {
  const current = worker(id);
  if (!canTransitionParticipant(current.state, next)) return false;
  putWorker({ ...current, state: next });
  return true;
};

export const promote = (id: WorkerId) => {
  if (activeCount() >= 1) return;
  moveWorker(id, 'running');
};

export const finish = (id: WorkerId, terminal: TerminalState) => {
  moveWorker(id, terminal);
};

export const block = (id: WorkerId) => {
  if (worker(id).state !== 'running') return;
  moveWorker(id, 'blocked');
};

export const unblock = (id: WorkerId) => {
  if (worker(id).state !== 'blocked') return;
  moveWorker(id, 'running');
};

export const waitWorker = (id: WorkerId) => {
  if (worker(id).state !== 'running') return;
  moveWorker(id, 'waiting');
};

export const promptAgain = (id: WorkerId) => {
  if (activeCount() >= 1) return;
  if (!isTerminalParticipantState(worker(id).state)) return;
  moveWorker(id, 'running');
};

export const probeNext = (next: ParticipantState) => {
  if (!canTransitionParticipant(probe, next)) return;
  probe = next;
};

export const slotLimit = () => activeCount() <= 1;

export const rootCoordinatorNeverUsesSlot = () => isRootCoordinator(root) && !isActiveWorkerSlot(root);

export const activeSlotStatesAreRunningOrBlocked = () =>
  isActiveWorkerSlot(w1) === (w1.state === 'running' || w1.state === 'blocked') &&
  isActiveWorkerSlot(w2) === (w2.state === 'running' || w2.state === 'blocked');

const terminalRulesFor = (state: ParticipantState) => {
  if (!isTerminalParticipantState(state)) return true;
  const canCancel = state === 'completed' || state === 'failed';
  return (
    !canTransitionParticipant(state, 'queued') &&
    !canTransitionParticipant(state, 'waiting') &&
    !canTransitionParticipant(state, 'blocked') &&
    !canTransitionParticipant(state, 'completed') &&
    !canTransitionParticipant(state, 'failed') &&
    canTransitionParticipant(state, 'cancelled') === canCancel &&
    canTransitionParticipant(state, 'running') &&
    !canTransitionParticipant(state, state)
  );
};

export const probeTerminalRules = () => terminalRulesFor(probe);
export const workerTerminalRules = () => terminalRulesFor(w1.state) && terminalRulesFor(w2.state);

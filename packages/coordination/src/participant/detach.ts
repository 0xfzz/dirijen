/**
 * Coordinator seat: detaching.
 *
 * A run outlives the chat session that coordinates it. When that session is
 * deleted the seat keeps its address and its mail but loses its session, so
 * children keep working, reports wait in the inbox, and a person can adopt the
 * run into another session.
 */

import type { JournalService } from '../journal.ts';
import { isRootCoordinator } from '../participant/fsm.ts';
import type { CoordStore } from '../store.ts';
import type { Participant } from '../types.ts';

export interface DetachDeps {
  readonly store: CoordStore;
  readonly journal: Pick<JournalService, 'append'>;
  readonly now: () => number;
}

/** Whether `participant` is a root coordinator currently without a session. */
export function isDetachedSeat(participant: Participant): boolean {
  return isRootCoordinator(participant) && participant.sessionId === null;
}

/**
 * Release the seat from its (gone) session. A running or blocked turn can never
 * finish, so the seat parks in `waiting`. Returns the detached coordinator, or
 * `null` when there was nothing to detach.
 */
export async function detachSeat(
  deps: DetachDeps,
  participant: Participant,
  reason: string,
): Promise<Participant | null> {
  if (!isRootCoordinator(participant) || participant.sessionId === null) return null;
  const previousSessionId = participant.sessionId;
  const detached = deps.store.transaction((): Participant | null => {
    const current = deps.store.getParticipant(participant.id);
    if (current === null || current.sessionId !== previousSessionId) return null;
    const parked = current.state === 'running' || current.state === 'blocked';
    const next: Participant = {
      ...current,
      sessionId: null,
      ...(parked ? { state: 'waiting' as const } : {}),
      updatedAt: deps.now(),
    };
    deps.store.putParticipant(next);
    return next;
  });
  if (detached === null) return null;
  await deps.journal.append({
    type: 'coordinator.detached',
    rootId: detached.rootId,
    subjectId: detached.id,
    data: { participantId: detached.id, sessionId: previousSessionId, reason },
  });
  return detached;
}

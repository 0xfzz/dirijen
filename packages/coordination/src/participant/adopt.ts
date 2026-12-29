/**
 * Coordinator seat: adopting.
 *
 * Only a person can bind a detached run to a session. This is a host API, not a
 * broker method, so no agent lease can reach it; silently handing a run's spawn
 * rights to whichever chat happens to share a folder would be an authority
 * transfer nobody approved (DEC-03).
 */

import type { Dirijen } from '@dirijen/protocol';
import type { JournalService } from '../journal.ts';
import type { ParentWakeService } from '../parent-wake.ts';
import { isDurableWake } from '../parent-wake.ts';
import { isRootCoordinator } from '../participant-fsm.ts';
import { adoptRefusal } from '../policy/seat.ts';
import type { CoordStore } from '../store.ts';
import type { AdoptRunInput, AuthorityPort, Participant } from '../types.ts';
import { CoordError } from '../types.ts';
import type { WatchService } from '../watch.ts';

export interface AdoptDeps {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly authority: AuthorityPort;
  readonly watch: WatchService;
  readonly parentWake: ParentWakeService | undefined;
  readonly dirijen: Dirijen | undefined;
  readonly now: () => number;
  readonly sessionTokenCache: Map<string, { token: string; participant: Participant }>;
  readonly recycleIdleHandleForEnv: (sessionId: string, allowWorkingSession?: boolean) => Promise<void>;
  readonly ensureSessionTokenCached: (participant: Participant) => Promise<void>;
}

async function sessionExists(dirijen: Dirijen | undefined, sessionId: string): Promise<boolean> {
  if (dirijen === undefined) return true;
  try {
    await dirijen.sessions.get(sessionId);
    return true;
  } catch {
    return false;
  }
}

/** Reject anything that would make the seat ambiguous; returns the coordinator to adopt into. */
async function assertAdoptable(deps: AdoptDeps, input: AdoptRunInput): Promise<Participant> {
  const { store, dirijen } = deps;
  const coordinator = store.getParticipant(input.rootId);
  if (coordinator === null || !isRootCoordinator(coordinator)) {
    throw new CoordError('PARTICIPANT_NOT_FOUND', `no run '${input.rootId}' to adopt`);
  }
  const run = store.getRun(coordinator.id);
  const bound = store.getParticipantBySessionId(input.sessionId);
  const refusal = adoptRefusal({
    runState: run?.state ?? null,
    seatOccupied: coordinator.sessionId !== null && (await sessionExists(dirijen, coordinator.sessionId)),
    sessionBinding: bound === null ? 'none' : bound.id === coordinator.id ? 'seat' : 'other',
    sessionExists: await sessionExists(dirijen, input.sessionId),
  });
  if (refusal === 'run_not_active') {
    throw new CoordError(
      'INVALID_STATE',
      `run '${coordinator.id}' is ${run?.state}; only an active run can be adopted`,
    );
  }
  if (refusal === 'seat_occupied') {
    throw new CoordError(
      'INVALID_STATE',
      `run '${coordinator.id}' is still coordinated by session '${coordinator.sessionId}'`,
      'Only a run whose coordinating session is gone can be adopted.',
    );
  }
  if (refusal === 'session_in_other_run') {
    throw new CoordError(
      'TARGET_IN_OTHER_RUN',
      `session '${input.sessionId}' is already part of run '${bound?.rootId}'`,
      'Choose a session that is not part of another run.',
    );
  }
  if (refusal === 'session_missing') {
    throw new CoordError('INVALID_STATE', `session '${input.sessionId}' does not exist`);
  }
  return coordinator;
}

export function createAdopt(deps: AdoptDeps): (input: AdoptRunInput) => Promise<Participant> {
  const { store, journal, authority, watch, parentWake, now, sessionTokenCache } = deps;
  return async (input) => {
    const coordinator = await assertAdoptable(deps, input);
    const previousSessionId = coordinator.sessionId;
    await deps.recycleIdleHandleForEnv(input.sessionId, true);

    const adopted = store.transaction((): Participant => {
      const ts = now();
      const next: Participant = {
        ...coordinator,
        sessionId: input.sessionId,
        // The new occupant starts idle; a failed or finished seat is reopened by being adopted.
        state: 'waiting',
        updatedAt: ts,
      };
      const { report: _report, reportSource: _source, error: _error, ...clean } = next;
      store.putParticipant(clean);
      const run = store.getRun(coordinator.id);
      if (run !== null) store.putRun({ ...run, originSessionId: input.sessionId, updatedAt: ts });
      return clean;
    });

    // The old session's token is dead; rotate so only the new occupant holds a lease.
    if (previousSessionId !== null) sessionTokenCache.delete(previousSessionId);
    await authority.revoke(adopted.id);
    await deps.ensureSessionTokenCached(adopted);
    await watch.watch(adopted.id);
    await journal.append({
      type: 'coordinator.adopted',
      rootId: adopted.rootId,
      subjectId: adopted.id,
      data: {
        participantId: adopted.id,
        sessionId: input.sessionId,
        previousSessionId,
        ...(input.actor !== undefined ? { actor: input.actor } : {}),
      },
    });
    // Mail held while the seat was empty is delivered to its new occupant.
    if (parentWake !== undefined && isDurableWake(parentWake)) parentWake.wakeRecipient(adopted.id);
    return adopted;
  };
}

/**
 * Session-scoped lease lookup: the token a session uses to call coordination tools.
 */

import { isRootCoordinator, isTerminalParticipantState } from '../participant/fsm.ts';
import type { CoordStore } from '../store.ts';
import type { AuthorityPort, Participant } from '../types.ts';
import { CoordError } from '../types.ts';

export interface SessionLeaseDeps {
  readonly store: CoordStore;
  readonly authority: AuthorityPort;
  readonly sessionTokenCache: Map<string, { token: string; participant: Participant }>;
  readonly recycleIdleHandleForEnv: (sessionId: string, allowWorkingSession?: boolean) => Promise<void>;
  readonly ensureSessionTokenCached: (participant: Participant) => Promise<void>;
}

type SessionLease = { participant: Participant; token: string };

export function createSessionLeases(deps: SessionLeaseDeps) {
  const { store, authority, sessionTokenCache, recycleIdleHandleForEnv, ensureSessionTokenCached } = deps;

  const requireSessionLease = (sessionId: string): SessionLease => {
    const cached = sessionTokenCache.get(sessionId);
    if (cached === undefined) {
      throw new CoordError('INVALID_STATE', `no coordination lease is available for session '${sessionId}'`);
    }
    return { participant: cached.participant, token: cached.token };
  };

  const existingSessionLease = async (
    sessionId: string,
    participant: Participant,
    allowWorkingSession: boolean,
  ): Promise<SessionLease> => {
    let cached = sessionTokenCache.get(sessionId);
    if (cached !== undefined && (await authority.verify(cached.token)) === null) {
      sessionTokenCache.delete(sessionId);
      cached = undefined;
    }
    if (cached !== undefined) {
      // The cached snapshot can be stale; a coordinator that failed or was
      // cancelled must not keep a spawn-capable lease until a person re-prompts it.
      const fresh = store.getParticipant(participant.id) ?? cached.participant;
      if (isRootCoordinator(fresh) && (fresh.state === 'failed' || fresh.state === 'cancelled')) {
        throw new CoordError(
          'INVALID_STATE',
          `session '${sessionId}' coordinator is ${fresh.state}`,
          'Send the origin chat a new message or adopt the run before using coordination tools.',
        );
      }
      return { participant: fresh, token: cached.token };
    }
    if (isTerminalParticipantState(participant.state)) {
      throw new CoordError(
        'INVALID_STATE',
        `session '${sessionId}' participant is ${participant.state}`,
        'Resume or re-prompt the participant before using coordination tools.',
      );
    }
    await recycleIdleHandleForEnv(sessionId, allowWorkingSession);
    await ensureSessionTokenCached(participant);
    return requireSessionLease(sessionId);
  };

  return { requireSessionLease, existingSessionLease };
}

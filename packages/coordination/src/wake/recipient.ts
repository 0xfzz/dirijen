/**
 * Where a wake can land: which chat hears for an empty coordinator seat, and
 * whether that chat is still working.
 */

import type { Dirijen } from '@dirijen/protocol';
import { isRootCoordinator } from '../participant/fsm.ts';
import type { CoordStore } from '../store.ts';
import type { Participant } from '../types.ts';

/** The seat of the chat that opened `target`'s run, when nobody sits in its coordinator. */
export function openerSeat(
  store: Pick<CoordStore, 'getRun' | 'getParticipantBySessionId'>,
  target: Participant,
): Participant | null {
  if (target.sessionId !== null || !isRootCoordinator(target)) return null;
  const creator = store.getRun(target.id)?.creatorSessionId;
  return creator === undefined ? null : store.getParticipantBySessionId(creator);
}

/** A turn is in flight, including one paused on a permission or a question. */
export async function isMidTurn(dirijen: Dirijen | undefined, seat: Participant): Promise<boolean> {
  if (dirijen === undefined || seat.sessionId === null) return false;
  // A session that cannot be read is not held: the send itself reports and retries.
  const session = await dirijen.sessions.get(seat.sessionId).catch(() => null);
  return session?.state === 'starting' || session?.state === 'working' || session?.state === 'blocked';
}

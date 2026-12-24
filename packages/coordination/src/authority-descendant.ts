/**
 * Pure multi-hop descendant check split out of `authority.ts` so policy
 * modules can be modeled without loading `node:crypto`.
 */
import type { CoordStore } from './store.ts';
import { CAP_CEILINGS, type ParticipantId } from './types.ts';

/** Walk `parentId` links (bounded by `maxHops`) to verify multi-hop ownership. */
export function isDescendant(
  store: Pick<CoordStore, 'getParticipant'>,
  ancestorId: ParticipantId,
  targetId: ParticipantId,
  maxHops = CAP_CEILINGS.maxDepth + 2,
): boolean {
  let currentId: ParticipantId | null = targetId;
  for (let hop = 0; hop <= maxHops && currentId !== null; hop += 1) {
    if (currentId === ancestorId) return true;
    const participant = store.getParticipant(currentId);
    if (participant === null) return false;
    currentId = participant.parentId;
  }
  return false;
}

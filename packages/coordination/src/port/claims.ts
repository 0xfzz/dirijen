/**
 * Claims a host uses when it drives coordination on behalf of something that is
 * not an agent (a plugin, a script). They are the run coordinator's default
 * claims, so the same catalog, cap and scope rules apply as for the coordinator
 * agent: a driver can spawn catalog profiles within the default caps, and cannot
 * pick a model, author the catalog, or widen what a child may do.
 */

import type { LeaseClaims, ParticipantId } from '../types.ts';
import { COORDINATOR_DEFAULT_SCOPES, DEFAULT_COORD_CAPS } from '../types.ts';

export function coordinatorDriveClaims(rootId: ParticipantId): LeaseClaims {
  return {
    leaseId: 'lse_drive' as LeaseClaims['leaseId'],
    subjectId: rootId,
    kind: 'coordinator',
    rootId,
    parentId: null,
    depth: 0,
    scopes: COORDINATOR_DEFAULT_SCOPES,
    caps: DEFAULT_COORD_CAPS,
  };
}

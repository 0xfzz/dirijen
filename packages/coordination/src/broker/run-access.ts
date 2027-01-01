/**
 * Which runs a lease may list or read. A person's host token (the catalog author)
 * reads every run. An agent reads the run it sits in, and, for a coordinator, the
 * runs its chat started, opened or holds a seat in.
 */

import type { CoordService } from '../service.ts';
import {
  CoordError,
  type CoordRun,
  isCatalogAuthor,
  type LeaseClaims,
  type ParticipantId,
} from '../types.ts';

export type RunReadGate = (run: Pick<CoordRun, 'id' | 'originSessionId' | 'creatorSessionId'>) => boolean;

/** Read the caller's seats once, then answer per run. */
export function runReadGate(service: CoordService, claims: LeaseClaims): RunReadGate {
  if (isCatalogAuthor(claims.scopes)) return () => true;
  const sessionId =
    claims.kind === 'coordinator'
      ? (service.store.getParticipant(claims.subjectId)?.sessionId ?? null)
      : null;
  if (sessionId === null) return (run) => run.id === claims.rootId;
  const seats = new Set(
    service.store
      .listParticipants()
      .filter((participant) => participant.sessionId === sessionId)
      .map((participant) => participant.rootId),
  );
  return (run) =>
    run.id === claims.rootId ||
    run.originSessionId === sessionId ||
    run.creatorSessionId === sessionId ||
    seats.has(run.id);
}

export function assertReadableRun(service: CoordService, claims: LeaseClaims, runId: ParticipantId): void {
  // The common case, answered without reading the caller's seats.
  if (runId === claims.rootId) return;
  const run = service.store.getRun(runId) ?? { id: runId, originSessionId: null };
  if (runReadGate(service, claims)(run)) return;
  throw new CoordError(
    'UNAUTHORISED',
    `run '${runId}' belongs to another chat`,
    undefined,
    'Use agent_run({action:"list"}) to see the runs this chat can read.',
  );
}

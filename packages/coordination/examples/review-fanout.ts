/**
 * Example orchestrator: fan a question out to several reviewers, wait for all of
 * them, and keep the results in the run's blackboard.
 *
 * It is a plain async function over `CoordinationPort`, so the same code runs in
 * process (a host or a test) and over the broker (an agent or script holding a
 * lease). Nothing here touches a store, a socket or a vendor adapter.
 */

import type { CoordinationPort, Participant, ParticipantId } from '../src/index.ts';

export interface ReviewFanOutInput {
  readonly cwd: string;
  readonly rootId: ParticipantId;
  /** Catalog profile ids to review with; each becomes one reviewer. */
  readonly profileIds: readonly string[];
  readonly brief: string;
  readonly timeoutMs?: number;
}

export interface ReviewFanOutResult {
  readonly reviews: readonly { readonly participantId: ParticipantId; readonly summary: string }[];
  readonly failed: readonly ParticipantId[];
}

export async function reviewFanOut(
  port: CoordinationPort,
  input: ReviewFanOutInput,
): Promise<ReviewFanOutResult> {
  const reviewers: Participant[] = [];
  for (const [index, profileId] of input.profileIds.entries()) {
    reviewers.push(
      await port.spawn({
        profileId,
        cwd: input.cwd,
        role: 'reviewer',
        name: `reviewer-${index + 1}`,
        brief: input.brief,
        rootId: input.rootId,
        parentId: input.rootId,
      }),
    );
  }
  // `join` reads stored state first, so a reviewer that finished early is never missed.
  const settled = await port.join(
    reviewers.map((reviewer) => reviewer.id),
    { rootId: input.rootId, ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}) },
  );
  const reviews = settled
    .filter((participant) => participant.state === 'completed')
    .map((participant) => ({
      participantId: participant.id,
      summary: participant.report?.summary ?? '',
    }));
  const failed = settled.filter((participant) => participant.state !== 'completed').map((p) => p.id);
  // The blackboard survives a host restart, so a resumed workflow can see what finished.
  await port.state.put(input.rootId, 'review-fanout:result', { reviews, failed });
  return { reviews, failed };
}

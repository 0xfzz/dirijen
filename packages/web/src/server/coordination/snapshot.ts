/**
 * Read-model snapshot assembly for coordination run views.
 */

import type { CoordService, ParticipantId } from '@dirijen/coordination';

export async function buildRunSnapshot(
  service: CoordService,
  rootId: ParticipantId,
  sessionId: string | null,
) {
  const run = service.store.getRun(rootId);
  const participants = service.store.listParticipants({ rootId });
  const rootParticipant = participants.find((p) => p.id === rootId) ?? null;
  const selfParticipant =
    (sessionId !== null ? service.store.getParticipantBySessionId(sessionId) : null) ?? rootParticipant;
  const messages = service.store.listMessages({ rootId, limit: 200 });
  const stateEntries = await service.state.list(rootId, { limit: 100 });
  const journal = await service.journal.read({ rootId, tail: true, limit: 200 });
  const pendingAnswerCount = service.store.listMessages({
    rootId,
    status: ['pending', 'delivered'],
    kind: ['question', 'escalation'],
  }).length;
  return {
    sessionId,
    rootId,
    ...(run !== null ? { run } : {}),
    selfParticipant,
    ...(selfParticipant?.caps !== undefined ? { caps: selfParticipant.caps } : {}),
    participants,
    messages,
    stateEntries,
    events: journal.events,
    headSeq: journal.headSeq,
    truncated: journal.truncated,
    pendingAnswerCount,
  };
}

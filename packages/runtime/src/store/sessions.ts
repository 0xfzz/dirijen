/**
 * In-memory session aggregate operations shared by the runtime store.
 */
import type { SqlStatement } from '@dirijen/platform';
import type { PendingAttention, Session } from '@dirijen/protocol';

export interface SessionMaps {
  readonly sessions: Map<string, Session>;
  readonly requests: Map<string, PendingAttention>;
  readonly dirtySessions: Map<string, Session>;
}

export function putSessionInMemory(
  maps: SessionMaps,
  session: Session,
  onPersist: (session: Session) => void,
): void {
  maps.sessions.set(session.id, session);
  // The synchronous path supersedes any coalesced write pending for this id.
  maps.dirtySessions.delete(session.id);
  onPersist(session);
}

export function touchSessionInMemory(maps: SessionMaps, session: Session, onScheduled: () => void): void {
  maps.sessions.set(session.id, session);
  maps.dirtySessions.set(session.id, session);
  onScheduled();
}

export function deleteSessionInMemory(maps: SessionMaps, id: string): void {
  maps.dirtySessions.delete(id);
  maps.sessions.delete(id);
  for (const [reqId, record] of maps.requests) {
    if (record.request.sessionId === id) maps.requests.delete(reqId);
  }
}

export function sessionRequestsOf(
  requests: Map<string, PendingAttention>,
  sessionId: string,
): PendingAttention[] {
  return [...requests.values()].filter((record) => record.request.sessionId === sessionId);
}

export function deleteSessionRows(
  id: string,
  statements: {
    readonly deleteAttentionForSession: SqlStatement | null;
    readonly deleteSession: SqlStatement | null;
    readonly deleteSearchSession: SqlStatement | null;
    readonly deleteChunkSession: SqlStatement | null;
  },
): void {
  if (statements.deleteAttentionForSession === null || statements.deleteSession === null) return;
  statements.deleteAttentionForSession.run(id);
  statements.deleteSession.run(id);
  statements.deleteSearchSession?.run(id);
  statements.deleteChunkSession?.run(id);
}

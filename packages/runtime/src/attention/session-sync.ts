/**
 * Helpers keeping `Session.pendingAttention` synchronized with authoritative
 * `PendingAttention.phase` records owned by the attention router.
 */
import type { PendingAttention, Session } from '@dirijen/protocol';
import type { AttentionRouter } from '../attention.ts';

/** Add a request id to `session.pendingAttention` if not already present. */
export function addPendingAttention(session: Session, requestId: string): boolean {
  if (session.pendingAttention.includes(requestId)) return false;
  session.pendingAttention.push(requestId);
  return true;
}

/** Remove a request id from `session.pendingAttention` once no longer pending. */
export function removePendingAttention(session: Session, requestId: string): boolean {
  const next = session.pendingAttention.filter((id) => id !== requestId);
  if (next.length === session.pendingAttention.length) return false;
  session.pendingAttention = next;
  return true;
}

/**
 * Reconcile `session.pendingAttention` against this session's `phase === 'pending'`
 * records. State written while harness ids were public may name an ask that another
 * session's record has since overwritten.
 */
export function syncPendingAttention(
  session: Session,
  getRecord: (requestId: string) => PendingAttention | undefined,
): string[] {
  const next = session.pendingAttention.filter((id) => {
    const record = getRecord(id);
    return record?.phase === 'pending' && record.request.sessionId === session.id;
  });
  session.pendingAttention = next;
  return next;
}

/** Expire all pending attention requests for `session` and reconcile its badge list. */
export function expirePendingAttention(
  router: Pick<AttentionRouter, 'expireSession'> & Partial<Pick<AttentionRouter, 'get'>>,
  session: Session,
  reason: string,
): string[] {
  router.expireSession(session.id, reason);
  return syncPendingAttention(session, (requestId) => router.get?.(requestId));
}

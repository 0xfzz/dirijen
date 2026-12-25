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

/** Reconcile `session.pendingAttention` against authoritative `phase === 'pending'` records. */
export function syncPendingAttention(
  session: Session,
  getRecord: (requestId: string) => PendingAttention | undefined,
): string[] {
  const next = session.pendingAttention.filter((id) => getRecord(id)?.phase === 'pending');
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

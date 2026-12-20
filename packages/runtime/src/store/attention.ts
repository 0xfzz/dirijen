/**
 * Attention-request aggregate operations shared by the runtime store.
 */
import type { SqlStatement } from '@dirijen/platform';
import type { PendingAttention } from '@dirijen/protocol';

export function putAttentionInMemory(
  requests: Map<string, PendingAttention>,
  record: PendingAttention,
  upsert: SqlStatement | null,
): void {
  requests.set(record.request.id, record);
  upsert?.run(record.request.id, record.request.sessionId, JSON.stringify(record));
}

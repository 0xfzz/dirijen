import type { NativeHistoryPage } from '../../contract/adapter.ts';
import type { Message } from '../../contract/message.ts';

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 200;

/**
 * One newest-first page of a chronological message list.
 *
 * The cursor is the index of the oldest message already served. Harness transcripts
 * only append, so an index stays true while a live session keeps writing: paging
 * older never shifts. A cursor that is not one of ours is refused, never guessed at.
 */
export function pageNewestFirst(
  messages: Message[],
  cursor: string | undefined,
  limit: number | undefined,
): NativeHistoryPage {
  const size = Math.min(Math.max(Math.trunc(limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  let end = messages.length;
  if (cursor !== undefined) {
    const parsed = Number(cursor);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > messages.length) {
      throw new Error(`invalid history cursor '${cursor}'`);
    }
    end = parsed;
  }
  const start = Math.max(0, end - size);
  return { messages: messages.slice(start, end), ...(start > 0 ? { nextCursor: String(start) } : {}) };
}

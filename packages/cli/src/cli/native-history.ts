/**
 * Paginated native-history loader used by `dirijen read` when the projected
 * log is empty. Pagination bounds are named constants and overridable for tests;
 * failures are reported through the injected callback instead of being
 * swallowed as an empty transcript.
 */
import type { Dirijen, Message } from '@dirijen/protocol';

export const NATIVE_HISTORY_PAGE_SIZE = 200;
export const NATIVE_HISTORY_MAX_PAGES = 20;

export interface NativeHistoryOptions {
  readonly tail?: number | undefined;
  readonly pageSize?: number | undefined;
  readonly maxPages?: number | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

/**
 * Read native-history pages newest-first until exhausted, a cursor repeats, or
 * `maxPages` is reached; return the collected messages oldest-first.
 */
export async function loadNativeHistory(
  sessions: Pick<Dirijen['sessions'], 'nativeHistory'>,
  sessionId: string,
  options: NativeHistoryOptions = {},
): Promise<Message[]> {
  const pageSize = options.pageSize ?? NATIVE_HISTORY_PAGE_SIZE;
  const maxPages = options.maxPages ?? NATIVE_HISTORY_MAX_PAGES;
  const all: Message[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < maxPages; page += 1) {
      const result = await sessions.nativeHistory(sessionId, {
        ...(cursor !== undefined ? { cursor } : {}),
        limit: pageSize,
      });
      all.unshift(...result.messages);
      if (result.nextCursor === undefined || result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
  } catch (error) {
    options.onError?.(error);
  }
  return options.tail !== undefined ? all.slice(-options.tail) : all;
}

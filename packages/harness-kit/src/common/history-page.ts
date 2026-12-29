import type { Message, NativeHistoryPage } from '@dirijen/protocol/adapter';

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 200;

/** Remove only tool-pairing entries for blocks whose messages left the window. */
export function releaseEvictedToolCalls(
  released: readonly Message[],
  toolBlocks: Map<string, Extract<Message['blocks'][number], { type: 'tool_call' }>>,
): void {
  for (const message of released) {
    for (const block of message.blocks) {
      if (block.type === 'tool_call' && toolBlocks.get(block.id) === block) toolBlocks.delete(block.id);
    }
  }
}

/** The result of offering one native message to an incremental history window. */
export interface NativeHistoryAdmission {
  /** Whether the message was admitted before the exclusive cursor boundary. */
  accepted: boolean;
  /** Payloads no longer retained, either over the cap or beyond the cursor. */
  released: Message[];
}

/** A bounded newest-page accumulator for an append-only native transcript. */
export interface NativeHistoryWindow {
  /** Clamped message budget: default 40, minimum 1, maximum 200. */
  readonly limit: number;
  /** Exclusive native `message.seq` boundary; absent means the newest page. */
  readonly end: number | undefined;
  add(message: Message): NativeHistoryAdmission;
  page(): NativeHistoryPage;
}

function historyLimit(limit: number | undefined): number {
  const requested = Math.trunc(limit ?? DEFAULT_LIMIT);
  return Number.isNaN(requested) ? DEFAULT_LIMIT : Math.min(Math.max(requested, 1), MAX_LIMIT);
}

function historyEnd(cursor: string | undefined): number | undefined {
  if (cursor === undefined) return undefined;
  const parsed = Number(cursor);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`invalid history cursor '${cursor}'`);
  return parsed;
}

function createHistoryWindow(cursor: string | undefined, rawLimit: number | undefined): NativeHistoryWindow {
  const end = historyEnd(cursor);
  const limit = historyLimit(rawLimit);
  const messages: Message[] = [];
  let hasOlder = false;
  return {
    limit,
    end,
    add(message) {
      if (end !== undefined && message.seq >= end) return { accepted: false, released: [message] };
      const released: Message[] = [];
      if (messages.length === limit) {
        const dropped = messages.shift();
        if (dropped) {
          released.push(dropped);
          hasOlder = true;
        }
      }
      messages.push(message);
      return { accepted: true, released };
    },
    page() {
      const oldest = messages[0];
      return {
        messages: [...messages],
        ...(hasOlder && oldest ? { nextCursor: String(oldest.seq) } : {}),
      };
    },
  };
}

/**
 * One newest-first page of a chronological message list. The original three-
 * argument form keeps its zero-based message-index cursor exactly unchanged.
 *
 * The two-argument form creates an incremental accumulator for adapters that
 * stream native files. Its cursor is still the same opaque string on the public
 * request, but carries the oldest physical/native `seq` already served. Released
 * messages let native readers prune their own tool-pairing or branch state.
 */
export function pageNewestFirst(
  messages: Message[],
  cursor: string | undefined,
  limit: number | undefined,
): NativeHistoryPage;
export function pageNewestFirst(cursor: string | undefined, limit: number | undefined): NativeHistoryWindow;
export function pageNewestFirst(
  messagesOrCursor: Message[] | string | undefined,
  cursorOrLimit: string | number | undefined,
  maybeLimit?: number,
): NativeHistoryPage | NativeHistoryWindow {
  if (!Array.isArray(messagesOrCursor)) {
    if (typeof cursorOrLimit === 'string') throw new TypeError('history limit must be numeric');
    return createHistoryWindow(messagesOrCursor, cursorOrLimit);
  }

  const messages = messagesOrCursor;
  const cursor = typeof cursorOrLimit === 'string' || cursorOrLimit === undefined ? cursorOrLimit : undefined;
  const size = historyLimit(maybeLimit);
  let end = messages.length;
  const parsedEnd = historyEnd(cursor);
  if (parsedEnd !== undefined) {
    if (parsedEnd > messages.length) throw new Error(`invalid history cursor '${cursor ?? ''}'`);
    end = parsedEnd;
  }
  const start = Math.max(0, end - size);
  return { messages: messages.slice(start, end), ...(start > 0 ? { nextCursor: String(start) } : {}) };
}

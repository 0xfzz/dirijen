import type { StreamItem } from '../../contracts/index.ts';
import { type EventStream, type HttpTransport, query } from '../runtime/http-transport.ts';
import { streamItemDecoder } from '../runtime/wire-feature-schemas.ts';

export interface EventStreamOptions {
  /** Only this session's events. Omit for every session. */
  sessionId?: string;
  /**
   * `true` (default) replay from the beginning, so a cold load builds the whole
   * state from the stream. `false` starts at "now" — use it when the transcript
   * is being rebuilt from `messages()` instead.
   */
  backfill?: boolean;
}

export interface EventStreamHandlers {
  onItem?(item: StreamItem): void;
  /** A transport failure. The stream retries on its own unless it was closed. */
  onError?(error: unknown, attempt: number): void;
  onOpen?(): void;
}

export interface EventsApi {
  /** Open the event stream. Returns a handle so the caller can stop following. */
  events(opts?: EventStreamOptions & EventStreamHandlers): EventStream;
}

/**
 * Backfill, then follow, resuming exactly where the last attempt stopped.
 *
 * The contract that makes this correct: `history()` and `subscribe()` yield the
 * same `StreamItem`, and `subscribe({ since })` is exclusive of `seq <= since`.
 * So a reconnect asks for `since=lastSeq` and receives precisely the missed tail
 * — no gap (nothing skipped) and no duplicate (nothing replayed).
 *
 * Plugin frames carry their own (epoch-based) sequence space and are never
 * replayed by `/api/events`, so they must not advance the cursor: a reconnect
 * that asked `since=<plugin seq>` would filter out every core event.
 */
export function createEventsApi(transport: HttpTransport): EventsApi {
  return {
    events: (opts = {}) => {
      let firstAttempt = true;
      return transport.openSseStream<StreamItem>({
        decode: streamItemDecoder,
        buildUrl: (cursor) => {
          const isInitial = firstAttempt;
          firstAttempt = false;
          return `/api/events${query({
            sessionId: opts.sessionId,
            since: cursor > 0 ? cursor : undefined,
            backfill: isInitial && opts.backfill === false ? '0' : undefined,
          })}`;
        },
        cursorOf: (item) => (item.stream === 'plugin' || item.stream === 'pane' ? 0 : item.seq),
        onItem: opts.onItem,
        onError: opts.onError,
        onOpen: opts.onOpen,
      });
    },
  };
}

/**
 * Live SSE event stream and server/core diagnostic log routes.
 */

import type { LogLevel, LogSource } from '../../shared/api.ts';
import { HttpError } from '../http.ts';
import type { LogBuffer } from '../log-buffer.ts';
import { createSseResponse, parseOptionalIntQuery, type WireModule, type WireServices } from '../router.ts';

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);
const VALID_LOG_SOURCES = new Set<LogSource>(['web', 'core']);

function parseLogFilters(query: Record<string, string | undefined>): {
  afterId?: number;
  level?: LogLevel;
  source?: LogSource;
  limit?: number;
} {
  const afterId = parseOptionalIntQuery(query.afterId, 'afterId');
  const limit = parseOptionalIntQuery(query.limit, 'limit');

  let level: LogLevel | undefined;
  if (query.level !== undefined && query.level !== '') {
    if (!VALID_LOG_LEVELS.has(query.level as LogLevel)) {
      throw new HttpError(400, 'INVALID_BODY', `invalid log level '${query.level}'`);
    }
    level = query.level as LogLevel;
  }

  let source: LogSource | undefined;
  if (query.source !== undefined && query.source !== '') {
    if (!VALID_LOG_SOURCES.has(query.source as LogSource)) {
      throw new HttpError(400, 'INVALID_BODY', `invalid log source '${query.source}'`);
    }
    source = query.source as LogSource;
  }

  return {
    ...(afterId !== undefined ? { afterId } : {}),
    ...(level !== undefined ? { level } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

/**
 * Mirror core session/runtime events into `logBuffer` so the web Logs panel
 * reflects harness activity even without separate stderr output.
 */
export function attachEventLogBridge(dirijen: WireServices['dirijen'], logBuffer: LogBuffer): () => void {
  const iterator = dirijen.events.subscribe({})[Symbol.asyncIterator]();
  let stopped = false;

  void (async () => {
    try {
      while (!stopped) {
        const next = await iterator.next();
        if (next.done || stopped) break;
        const item = next.value;
        if (item.stream === 'agent' && item.event.type === 'error') {
          logBuffer.push({
            level: 'error',
            source: 'core',
            message: `session ${item.sessionId}: ${item.event.message}`,
            data: { sessionId: item.sessionId, ...(item.event.code ? { code: item.event.code } : {}) },
          });
        } else if (item.stream === 'runtime' && item.event.type === 'prompt.submitted') {
          logBuffer.push({
            level: 'info',
            source: 'core',
            message: `prompt submitted on ${item.sessionId}`,
            data: { sessionId: item.sessionId, turnId: item.event.turnId },
          });
        }
      }
    } catch {
      // Closed when server shuts down.
    }
  })();

  return () => {
    stopped = true;
    void iterator.return?.();
  };
}

export const eventRoutes: WireModule = {
  name: 'events',
  register(app, { dirijen, clientState, logBuffer }) {
    app.get('/api/events', (c) => {
      const sessionId = c.req.query('sessionId');
      const backfill = c.req.query('backfill') !== '0' && c.req.query('backfill') !== 'false';
      const sinceHeader = c.req.header('last-event-id');
      const since = parseOptionalIntQuery(c.req.query('since') ?? sinceHeader, 'since');

      return createSseResponse(c, async ({ sendFrame }) => {
        const filter = { ...(sessionId ? { sessionId } : {}) };
        let lastSeq = since ?? -1;
        let ready = false;
        const buffered: Array<ReturnType<typeof clientState.decorateStreamItem>> = [];

        const iterator = dirijen.events
          .subscribe({ ...filter, ...(since !== undefined ? { since } : {}) })
          [Symbol.asyncIterator]();
        let aborted = false;

        const emit = (rawItem: Parameters<typeof clientState.decorateStreamItem>[0]): void => {
          const item = clientState.decorateStreamItem(rawItem);
          if (item.seq <= lastSeq) return;
          lastSeq = item.seq;
          sendFrame(item, String(item.seq));
        };

        void (async () => {
          try {
            while (!aborted) {
              const next = await iterator.next();
              if (next.done || aborted) break;
              if (!ready) {
                buffered.push(next.value);
              } else {
                emit(next.value);
              }
            }
          } catch {
            // Closed on client abort.
          }
        })();

        if (backfill) {
          for (const past of await dirijen.events.history({
            ...filter,
            ...(since !== undefined ? { since } : {}),
          })) {
            emit(past);
          }
        }

        ready = true;
        for (const queuedItem of buffered.splice(0, buffered.length)) {
          emit(queuedItem);
        }

        return () => {
          aborted = true;
          void iterator.return?.();
        };
      });
    });

    app.get('/api/logs', (c) => {
      const filters = parseLogFilters({
        afterId: c.req.query('afterId'),
        level: c.req.query('level'),
        source: c.req.query('source'),
        limit: c.req.query('limit'),
      });
      return c.json(
        {
          entries: logBuffer.list(filters),
          lastId: logBuffer.lastId(),
        },
        200,
      );
    });

    app.get('/api/logs/stream', (c) => {
      const lastEventId = c.req.header('last-event-id');
      const backfill = c.req.query('backfill') !== '0' && c.req.query('backfill') !== 'false';
      const filters = parseLogFilters({
        afterId: c.req.query('afterId') ?? lastEventId,
        level: c.req.query('level'),
        source: c.req.query('source'),
        limit: c.req.query('limit'),
      });

      return createSseResponse(c, async ({ sendFrame }) => {
        let lastSent = filters.afterId ?? 0;
        const unsubscribe = logBuffer.subscribe((entry) => {
          if (entry.id <= lastSent) return;
          if (filters.level !== undefined && entry.level !== filters.level) return;
          if (filters.source !== undefined && entry.source !== filters.source) return;
          lastSent = entry.id;
          sendFrame(entry, String(entry.id));
        });

        if (backfill) {
          for (const past of logBuffer.list(filters)) {
            if (past.id <= lastSent) continue;
            lastSent = past.id;
            sendFrame(past, String(past.id));
          }
        }

        return unsubscribe;
      });
    });
  },
};

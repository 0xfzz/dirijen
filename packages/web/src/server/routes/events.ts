/**
 * Live SSE event stream and server/core diagnostic log routes.
 */

import type { LogLevel, LogSource, StreamItem } from '@dirijen/web-sdk';
import { HttpError } from '../http.ts';
import type { LogBuffer } from '../log-buffer.ts';
import { createSseResponse, parseOptionalIntQuery, type WireModule, type WireServices } from '../router.ts';

const sseEncoder = new TextEncoder();

function encodeSseFrame(payload: unknown, id?: string): Uint8Array {
  const data = JSON.stringify(payload);
  return sseEncoder.encode(id !== undefined ? `id: ${id}\ndata: ${data}\n\n` : `data: ${data}\n\n`);
}

const sharedFrameCacheByState = new WeakMap<
  object,
  WeakMap<object, { readonly item: StreamItem; readonly bytes: Uint8Array }>
>();

function getSharedFrameCache(
  key: object,
): WeakMap<object, { readonly item: StreamItem; readonly bytes: Uint8Array }> {
  let cache = sharedFrameCacheByState.get(key);
  if (cache === undefined) {
    cache = new WeakMap();
    sharedFrameCacheByState.set(key, cache);
  }
  return cache;
}

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);
const PLUGIN_LOG_SOURCE_RE = /^plugin:[a-z0-9][a-z0-9-]*$/;

function isValidLogSource(value: string): value is LogSource {
  return value === 'web' || value === 'core' || PLUGIN_LOG_SOURCE_RE.test(value);
}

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
      throw new HttpError(400, 'INVALID_QUERY', `invalid log level '${query.level}'`);
    }
    level = query.level as LogLevel;
  }

  let source: LogSource | undefined;
  if (query.source !== undefined && query.source !== '') {
    if (!isValidLogSource(query.source)) {
      throw new HttpError(400, 'INVALID_QUERY', `invalid log source '${query.source}'`);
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
export function attachEventLogBridge(
  dirijen: WireServices['dirijen'],
  logBuffer: LogBuffer,
  hooks?: WireServices['hooks'],
): () => void {
  const iterator = dirijen.events.subscribe({})[Symbol.asyncIterator]();
  let stopped = false;

  void (async () => {
    try {
      while (!stopped) {
        const next = await iterator.next();
        if (next.done || stopped) break;
        const item = next.value;
        if (item.stream === 'agent' && item.event.type === 'permission.request' && hooks !== undefined) {
          void hooks.run('attention.onRequest', {
            sessionId: item.sessionId,
            request: item.event.request,
          });
        }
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

interface SharedSubscriber {
  onItem(item: StreamItem, encodedBytes: Uint8Array): void;
}

function createSharedEventBroadcaster(
  subscribeEvents: () => ReturnType<WireServices['dirijen']['events']['subscribe']>,
  clientState: WireServices['clientState'],
) {
  const subscribers = new Set<SharedSubscriber>();
  let iterator: AsyncIterator<ReturnType<WireServices['clientState']['decorateStreamItem']>> | null = null;
  let running = false;

  const ensurePump = (): void => {
    if (running) return;
    running = true;
    const it = subscribeEvents()[Symbol.asyncIterator]();
    iterator = it as AsyncIterator<ReturnType<WireServices['clientState']['decorateStreamItem']>>;
    void (async () => {
      try {
        while (running && subscribers.size > 0) {
          const next = await it.next();
          if (next.done || !running || subscribers.size === 0) break;
          const item = clientState.decorateStreamItem(next.value);
          const bytes = encodeSseFrame(item, String(item.seq));
          for (const sub of subscribers) {
            sub.onItem(item, bytes);
          }
        }
      } catch {
        // Core closed or stream stopped.
      } finally {
        if (iterator === it) {
          iterator = null;
          running = false;
        }
        void it.return?.();
      }
    })();
  };

  const stopIfEmpty = (): void => {
    if (subscribers.size > 0) return;
    running = false;
    const it = iterator;
    iterator = null;
    if (it) void it.return?.();
  };

  return {
    subscribe(sub: SharedSubscriber): () => void {
      subscribers.add(sub);
      ensurePump();
      return () => {
        subscribers.delete(sub);
        stopIfEmpty();
      };
    },
  };
}

export const eventRoutes: WireModule = {
  name: 'events',
  register(app, { dirijen, clientState, logBuffer, hooks, paneEvents, pluginEvents }) {
    let broadcaster: ReturnType<typeof createSharedEventBroadcaster> | null = null;
    const frameCache = getSharedFrameCache(clientState);

    app.get('/api/events', (c) => {
      const activeBroadcaster =
        broadcaster ?? createSharedEventBroadcaster(() => dirijen.events.subscribe({}), clientState);
      broadcaster = activeBroadcaster;
      const sessionId = c.req.query('sessionId');
      const backfill = c.req.query('backfill') !== '0' && c.req.query('backfill') !== 'false';
      const sinceHeader = c.req.header('last-event-id');
      const since = parseOptionalIntQuery(c.req.query('since') ?? sinceHeader, 'since');

      return createSseResponse(c, async ({ sendFrame, sendRaw }) => {
        const filter = { ...(sessionId ? { sessionId } : {}) };
        let lastSeq = since ?? -1;
        let ready = false;
        const buffered: Array<{ readonly item: StreamItem; readonly bytes: Uint8Array }> = [];
        let aborted = false;
        let pluginSeq = Date.now();
        const activePluginEvents = pluginEvents;
        const unsubscribePlugins = activePluginEvents
          ? activePluginEvents.subscribe((event) => {
              if (aborted) return;
              if (
                sessionId &&
                event.sessionId !== undefined &&
                event.sessionId !== null &&
                event.sessionId !== sessionId
              ) {
                return;
              }
              // Plugin frames already passed `events.onPublish` inside the plugin
              // manager (with the plugin-shaped payload), so they go straight out.
              pluginSeq += 1;
              const frame = {
                stream: 'plugin',
                seq: pluginSeq,
                at: event.at,
                sessionId: event.sessionId ?? null,
                pluginId: event.pluginId,
                event: { type: event.type, data: event.data },
                type: event.type,
              };
              sendFrame(frame, String(pluginSeq));
            })
          : () => {};

        const hasPublishHooks = hooks !== undefined && (hooks.has ? hooks.has('events.onPublish') : true);
        /** Serializes frames through `events.onPublish` so plugins see one policy point. */
        let publishChain: Promise<void> = Promise.resolve();
        const publishFrame = (frame: StreamItem, eventId: string, preEncoded?: Uint8Array): void => {
          if (aborted) return;
          if (!hasPublishHooks || hooks === undefined) {
            if (preEncoded !== undefined) {
              sendRaw(preEncoded);
            } else {
              sendFrame(frame, eventId);
            }
            return;
          }
          publishChain = publishChain
            .then(async () => {
              if (aborted) return;
              const hooked = (await hooks.run('events.onPublish', { item: frame })) as {
                item?: StreamItem;
                cancel?: boolean;
              };
              if (aborted || hooked?.cancel === true) return;
              sendFrame(hooked?.item ?? frame, eventId);
            })
            .catch((error: unknown) => {
              logBuffer.push({
                level: 'warn',
                source: 'web',
                message: 'events.onPublish hook failed; forwarding raw stream item',
                data: { error: error instanceof Error ? error.message : String(error) },
              });
              if (!aborted) sendFrame(frame, eventId);
            });
        };

        // Pane state is live-only too: same frame rules as plugin frames, so the
        // client keeps its replayable cursor in the core sequence space.
        let paneSeq = Date.now();
        const activePaneEvents = paneEvents ?? clientState.paneEvents;
        const unsubscribePanes = activePaneEvents.subscribe((delivered) => {
          if (aborted) return;
          paneSeq += 1;
          publishFrame(
            {
              stream: 'pane',
              seq: paneSeq,
              at: delivered.at,
              sessionId: null,
              paneId: delivered.paneId,
              event: delivered.event,
            },
            String(paneSeq),
          );
        });

        const emitEncoded = (item: StreamItem, bytes: Uint8Array): void => {
          if (item.seq <= lastSeq) return;
          lastSeq = item.seq;
          publishFrame(item, String(item.seq), bytes);
        };

        const emitRawHistory = (rawItem: Parameters<typeof clientState.decorateStreamItem>[0]): void => {
          if (rawItem.seq <= lastSeq) return;
          let cached = frameCache.get(rawItem);
          if (cached === undefined) {
            const decorated = clientState.decorateStreamItem(rawItem);
            cached = { item: decorated, bytes: encodeSseFrame(decorated, String(decorated.seq)) };
            frameCache.set(rawItem, cached);
          }
          emitEncoded(cached.item, cached.bytes);
        };

        const unsubscribeCore = activeBroadcaster.subscribe({
          onItem(item, bytes) {
            if (aborted) return;
            if (sessionId && item.sessionId !== sessionId) return;
            if (!ready) {
              buffered.push({ item, bytes });
              return;
            }
            emitEncoded(item, bytes);
          },
        });

        const abortCleanup = (): void => {
          aborted = true;
          buffered.length = 0;
          unsubscribeCore();
          unsubscribePlugins();
          unsubscribePanes();
        };

        if (backfill || since !== undefined) {
          for (const past of await dirijen.events.history({
            ...filter,
            ...(since !== undefined ? { since } : {}),
          })) {
            if (aborted) return abortCleanup;
            emitRawHistory(past);
          }
        }

        ready = true;
        for (const entry of buffered.splice(0, buffered.length)) {
          if (aborted) return abortCleanup;
          emitEncoded(entry.item, entry.bytes);
        }

        return abortCleanup;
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

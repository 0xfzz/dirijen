/**
 * Live SSE event stream and server/core diagnostic log routes.
 *
 * Route registration lives here; streaming helpers and query schemas live under
 * `server/events/`. Public exports are re-exported to preserve the module API.
 */

import type { StreamItem } from '@dirijen/web-sdk';
import { handleEventStreamRequest } from '../events/event-stream-route.ts';
import { parseLogFilters } from '../events/log-filters.ts';
import { createSharedEventBroadcaster } from '../events/shared-broadcaster.ts';
import { parseBoolQueryDefault } from '../query.ts';
import { createSseResponse, type WireModule } from '../router.ts';

export {
  isCoalescableDelta,
  mergeCoalescedDeltaFrames,
  type PendingSseFrame,
  SSE_DELTA_COALESCE_WINDOW_MS,
  SseDeltaCoalescer,
  type SseDeltaCoalescerOptions,
} from '../events/delta-coalescer.ts';
export { attachEventLogBridge, type EventLogBridgeOptions } from '../events/event-log-bridge.ts';

export const eventRoutes: WireModule = {
  name: 'events',
  register(app, { dirijen, clientState, logBuffer, hooks, paneEvents, pluginEvents }) {
    let broadcaster: ReturnType<typeof createSharedEventBroadcaster> | null = null;
    // Instance-scoped frame cache: decorated SSE frames are shared by every
    // subscriber of this wire instance, never across hosts/tests.
    const frameCache = new WeakMap<object, { readonly item: StreamItem; readonly bytes: Uint8Array }>();
    const now = (): number => Date.now();

    app.get('/api/events', (c) => {
      const activeBroadcaster =
        broadcaster ??
        createSharedEventBroadcaster(() => dirijen.events.subscribe({}), clientState, logBuffer);
      broadcaster = activeBroadcaster;
      return handleEventStreamRequest(c, {
        activeBroadcaster,
        frameCache,
        history: (query) => dirijen.events.history(query),
        clientState,
        logBuffer,
        hooks,
        paneEvents,
        pluginEvents,
        now,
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
      const backfill = parseBoolQueryDefault(c.req.query('backfill'), 'backfill', true);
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

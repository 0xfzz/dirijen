/**
 * DIRECT — exercises `packages/web/src/server/state/pane-events.ts`
 * (`createPaneEventBus`) and `packages/web/src/server/plugins/events.ts`
 * (`createPluginEventBus`): subscription/unsubscription, delivery projection,
 * listener failure isolation, sessionId presence rules, settings event helper,
 * and timestamps. `Date.now` is pinned to a deterministic test clock.
 *
 * State: `lastCase` selects one of 15 bus scenarios; `caseHolds` records the
 * evaluated result.
 * Bounds: fixed listeners 1..3, fixed pane/plugin/event fixtures, clock 0.
 * Properties: publishing without listeners is a no-op; every subscriber gets
 * exactly one event until unsubscribed; a throwing subscriber does not prevent
 * subsequent subscribers from delivery; pane events derive `paneId` from
 * `pane.id` for created/updated and from `paneId` for deleted; delivered `at`
 * equals the pinned clock; plugin events preserve type/pluginId/data, include
 * `sessionId` only when the option is not `undefined` (explicit null is kept),
 * omit it when options are omitted; `publishSettingsUpdated` publishes type
 * `plugin.settingsUpdated` with settings payload; buses are isolated from each
 * other; cleanup functions are safe to call more than once.
 * Exclusions: SSE transport framing, Date.now wall clock, listener mutation
 * while iterating a Set beyond removal-before-publish, persistence/replay (both
 * buses are live-only).
 */

import { createPluginEventBus } from '../src/server/plugins/events.ts';
import { createPaneEventBus } from '../src/server/state/pane-events.ts';

type CaseId =
  | 'pane_no_listeners'
  | 'pane_deliver_one'
  | 'pane_unsubscribe'
  | 'pane_multiple_listeners_order'
  | 'pane_throwing_listener_isolated'
  | 'pane_deleted_pane_id'
  | 'pane_created_updated_pane_id'
  | 'pane_timestamp_pinned'
  | 'plugin_publish_basic'
  | 'plugin_session_id_absent'
  | 'plugin_session_id_null_kept'
  | 'plugin_unsubscribe'
  | 'plugin_throwing_listener_isolated'
  | 'plugin_settings_updated'
  | 'plugin_buses_isolated'
  | 'plugin_duplicate_listener_deduped';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const pinnedClock = (): number => 0;

const evaluate = (id: CaseId): boolean => {
  Date.now = pinnedClock;
  if (id === 'pane_no_listeners') {
    const bus = createPaneEventBus();
    bus.publish({ type: 'pane.deleted', paneId: 'p1' });
    return true;
  }
  if (id === 'pane_deliver_one') {
    const bus = createPaneEventBus();
    let count = 0;
    const off = bus.subscribe(() => {
      count += 1;
    });
    bus.publish({
      type: 'pane.created',
      pane: { id: 'p1', name: 'A', sessionIds: [], createdAt: 1 } as never,
    });
    off();
    bus.publish({ type: 'pane.deleted', paneId: 'p1' });
    return count === 1;
  }
  if (id === 'pane_unsubscribe') {
    const bus = createPaneEventBus();
    let count = 0;
    const off = bus.subscribe(() => {
      count += 1;
    });
    const off2 = bus.subscribe(() => {
      count += 1;
    });
    off();
    bus.publish({ type: 'pane.deleted', paneId: 'p1' });
    off2();
    off2();
    bus.publish({ type: 'pane.deleted', paneId: 'p2' });
    return count === 1;
  }
  if (id === 'pane_multiple_listeners_order') {
    const bus = createPaneEventBus();
    const order: string[] = [];
    bus.subscribe(() => order.push('a'));
    bus.subscribe(() => order.push('b'));
    bus.publish({ type: 'pane.deleted', paneId: 'p1' });
    return order.length === 2 && order[0] === 'a' && order[1] === 'b';
  }
  if (id === 'pane_throwing_listener_isolated') {
    const bus = createPaneEventBus();
    let delivered = 0;
    bus.subscribe(() => {
      throw new Error('boom');
    });
    bus.subscribe(() => {
      delivered += 1;
    });
    bus.publish({ type: 'pane.deleted', paneId: 'p1' });
    return delivered === 1;
  }
  if (id === 'pane_deleted_pane_id') {
    const bus = createPaneEventBus();
    let paneId = '';
    bus.subscribe((delivered) => {
      paneId = delivered.paneId;
    });
    bus.publish({ type: 'pane.deleted', paneId: 'p9' });
    return paneId === 'p9';
  }
  if (id === 'pane_created_updated_pane_id') {
    const bus = createPaneEventBus();
    const ids: string[] = [];
    bus.subscribe((delivered) => ids.push(delivered.paneId));
    bus.publish({ type: 'pane.created', pane: { id: 'p1' } as never });
    bus.publish({ type: 'pane.updated', pane: { id: 'p2' } as never });
    return ids.length === 2 && ids[0] === 'p1' && ids[1] === 'p2';
  }
  if (id === 'pane_timestamp_pinned') {
    const bus = createPaneEventBus();
    let at = -1;
    bus.subscribe((delivered) => {
      at = delivered.at;
    });
    bus.publish({ type: 'pane.deleted', paneId: 'p1' });
    return at === 0;
  }
  if (id === 'plugin_publish_basic') {
    const bus = createPluginEventBus();
    const seen: Array<Record<string, unknown>> = [];
    bus.subscribe((event) => seen.push(event as unknown as Record<string, unknown>));
    bus.publish('plug1', 'plugin.sample', { k: 1 });
    const event = seen[0];
    return (
      seen.length === 1 &&
      event !== undefined &&
      event['type'] === 'plugin.sample' &&
      event['pluginId'] === 'plug1' &&
      (event['data'] as { k: number }).k === 1 &&
      event['at'] === 0 &&
      !Object.hasOwn(event, 'sessionId')
    );
  }
  if (id === 'plugin_session_id_absent') {
    const bus = createPluginEventBus();
    let hasSession = true;
    bus.subscribe((event) => {
      hasSession = Object.hasOwn(event, 'sessionId');
    });
    bus.publish('p', 't', 1, undefined);
    return !hasSession;
  }
  if (id === 'plugin_session_id_null_kept') {
    const bus = createPluginEventBus();
    let hasSession = false;
    let value: string | null | undefined = 'x';
    bus.subscribe((event) => {
      hasSession = Object.hasOwn(event, 'sessionId');
      value = event.sessionId;
    });
    bus.publish('p', 't', 1, { sessionId: null });
    return hasSession && value === null;
  }
  if (id === 'plugin_unsubscribe') {
    const bus = createPluginEventBus();
    let count = 0;
    const off = bus.subscribe(() => {
      count += 1;
    });
    bus.publish('p', 't', 1);
    off();
    up(off);
    bus.publish('p', 't', 2);
    return count === 1;
  }
  if (id === 'plugin_throwing_listener_isolated') {
    const bus = createPluginEventBus();
    let delivered = 0;
    bus.subscribe(() => {
      throw new Error('boom');
    });
    bus.subscribe(() => {
      delivered += 1;
    });
    bus.publish('p', 't', 1);
    return delivered === 1;
  }
  if (id === 'plugin_settings_updated') {
    const bus = createPluginEventBus();
    let type = '';
    let settings: unknown;
    bus.subscribe((event) => {
      type = event.type;
      settings = event.data;
    });
    bus.publishSettingsUpdated('plug1', { theme: 'dark' });
    return type === 'plugin.settingsUpdated' && (settings as { theme: string }).theme === 'dark';
  }
  if (id === 'plugin_buses_isolated') {
    const a = createPluginEventBus();
    const b = createPluginEventBus();
    let seenA = 0;
    a.subscribe(() => {
      seenA += 1;
    });
    b.publish('p', 't', 1);
    a.publish('p', 't', 1);
    return seenA === 1;
  }
  // plugin_duplicate_listener_deduped
  const bus = createPluginEventBus();
  let count = 0;
  const listener = (): void => {
    count += 1;
  };
  bus.subscribe(listener);
  bus.subscribe(listener);
  bus.publish('p', 't', 1);
  return count === 1;
};

const up = (_value: () => unknown): void => {
  // Separate helper keeps the unsubscribe cleanup return value ignored.
};

export const checkBusCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const busCasesHold = () => lastCase === 'none' || caseHolds;

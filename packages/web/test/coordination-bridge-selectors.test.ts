/**
 * T06-02 / P1-20 client coordination consolidation:
 * one shared event bridge per event hub, one debounce/reconnect path, lineage
 * derived from the shared source through canonical selectors, and views
 * consuming the canonical selector module instead of local copies.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { PluginStreamItem } from '@dirijen/web-sdk';
import type {
  CoordinationRunSnapshot,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
} from '@dirijen/web-sdk/client';
import { COORD_REFRESH_DEBOUNCE_MS, COORDINATION_PLUGIN_ID } from '../src/client/coordination/constants.ts';
import {
  type CoordinationBridgeTimers,
  type CoordinationEventSource,
  connectCoordinationRunStore,
  createCoordinationEventBridge,
} from '../src/client/coordination/event-bridge.ts';
import { CoordinationLineageStore } from '../src/client/coordination/lineage-store.ts';
import {
  countActiveDescendants,
  isPendingMessage,
  pendingMessages,
  selectChildrenByParent,
  selectCoordinationLineage,
  selectPendingCountByAddress,
  selectPendingInbox,
  toneClass,
} from '../src/client/coordination/selectors.ts';
import {
  applyCoordinationEvent,
  applyCoordinationRunSnapshot,
  type CoordinationRunClient,
  CoordinationRunStore,
  createInitialCoordinationRunState,
  parseCoordinationPluginEvent,
  selectChildrenByParent as storeSelectChildrenByParent,
  selectPendingInbox as storeSelectPendingInbox,
} from '../src/client/coordination/store.ts';

function participant(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return {
    id: 'p_root',
    address: 'agent:p_root',
    rootId: 'p_root',
    parentId: null,
    depth: 0,
    role: 'coordinator',
    name: 'root',
    sessionId: 'ses_origin',
    adapterId: null,
    model: null,
    state: 'running',
    turnCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function message(overrides: Partial<CoordMessageDto> = {}): CoordMessageDto {
  return {
    id: 'msg_1',
    seq: 1,
    rootId: 'p_root',
    from: 'agent:p_child',
    to: 'agent:p_root',
    kind: 'question',
    status: 'pending',
    body: 'which?',
    createdAt: 10,
    resolvedAt: null,
    ...overrides,
  };
}

function event(seq: number, overrides: Partial<CoordJournalEventDto> = {}): CoordJournalEventDto {
  return {
    seq,
    type: 'participant.prompted',
    rootId: 'p_root',
    subjectId: 'p_root',
    data: {},
    ts: 100 + seq,
    ...overrides,
  };
}

function pluginItem(pluginId: string, payload: unknown): PluginStreamItem {
  return {
    stream: 'plugin',
    seq: 1,
    at: 1,
    sessionId: null,
    pluginId,
    event: { type: 'journal', data: payload },
  } as unknown as PluginStreamItem;
}

interface FakeTimers extends CoordinationBridgeTimers {
  readonly active: () => number;
  advance(ms: number): void;
}

function createFakeTimers(): FakeTimers {
  let nextHandle = 1;
  const timers = new Map<number, { readonly due: number; readonly callback: () => void }>();
  let now = 0;
  return {
    setTimeout(callback, ms) {
      const handle = nextHandle;
      nextHandle += 1;
      timers.set(handle, { due: now + ms, callback });
      return handle;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    active: () => timers.size,
    advance(ms) {
      now += ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.due <= now)
          .sort((a, b) => a[1].due - b[1].due)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        due[1].callback();
      }
    },
  };
}

function createFakeEventHub(): {
  source: CoordinationEventSource;
  emit(item: PluginStreamItem): void;
  setConnected(connected: boolean): void;
  counts: { subscribe: number; observeStatus: number; activeEvents: number; activeStatus: number };
} {
  const eventListeners = new Set<(item: PluginStreamItem) => void>();
  const statusListeners = new Set<() => void>();
  let connected = false;
  const counts = { subscribe: 0, observeStatus: 0, activeEvents: 0, activeStatus: 0 };
  return {
    source: {
      subscribe(listener) {
        counts.subscribe += 1;
        counts.activeEvents += 1;
        eventListeners.add(listener);
        return () => {
          counts.activeEvents -= 1;
          eventListeners.delete(listener);
        };
      },
      observeStatus(listener) {
        counts.observeStatus += 1;
        counts.activeStatus += 1;
        statusListeners.add(listener);
        return () => {
          counts.activeStatus -= 1;
          statusListeners.delete(listener);
        };
      },
      status: () => ({ connected }),
    },
    emit(item) {
      for (const listener of [...eventListeners]) listener(item);
    },
    setConnected(next) {
      connected = next;
      for (const listener of [...statusListeners]) listener();
    },
    counts,
  };
}

function snapshot(overrides: Partial<CoordinationRunSnapshot> = {}): CoordinationRunSnapshot {
  return {
    sessionId: 'ses_origin',
    rootId: 'p_root',
    selfParticipant: participant(),
    participants: [
      participant(),
      participant({
        id: 'p_child',
        address: 'agent:p_child',
        parentId: 'p_root',
        depth: 1,
        role: 'implementer',
        name: 'backend',
        sessionId: 'ses_child',
        state: 'blocked',
      }),
    ],
    messages: [message()],
    events: [event(1)],
    headSeq: 1,
    truncated: false,
    pendingAnswerCount: 1,
    ...overrides,
  };
}

function fakeRunClient(counts: { run: number; participants: number }): CoordinationRunClient & {
  coordinationParticipants: () => Promise<{ participants: CoordParticipantDto[] }>;
} {
  return {
    coordinationRun: async () => {
      counts.run += 1;
      return snapshot();
    },
    coordinationParticipants: async () => {
      counts.participants += 1;
      return {
        participants: [
          participant(),
          participant({
            id: 'p_child',
            address: 'agent:p_child',
            parentId: 'p_root',
            depth: 1,
            role: 'implementer',
            name: 'backend',
            sessionId: 'ses_child',
            state: 'blocked',
          }),
        ],
      };
    },
    replyCoordinationMessage: async () => ({ message: message() }),
    sendCoordinationMessage: async () => ({ message: message() }),
    cancelCoordinationParticipant: async () => ({ participant: participant() }),
    integrateCoordinationParticipant: async () => ({ status: 'integrated' }),
    coordinationJournal: async () => ({ headSeq: 1, events: [], truncated: false }),
  };
}

test('one bridge subscription and one debounce/reconnect path serves run and lineage consumers', async () => {
  const hub = createFakeEventHub();
  hub.setConnected(true);
  const timers = createFakeTimers();
  const bridge = createCoordinationEventBridge({ events: hub.source, timers });
  const counts = { run: 0, participants: 0 };
  const client = fakeRunClient(counts);

  const runStore = new CoordinationRunStore({
    sessionId: 'ses_origin',
    client,
    bridge,
  });
  const disconnectRun = connectCoordinationRunStore(runStore, bridge);

  const lineageStore = new CoordinationLineageStore({ client, bridge });
  const releaseLineage = lineageStore.retain();
  await runStore.load();
  await Promise.resolve();
  const initialRunCalls = counts.run;
  const initialParticipantCalls = counts.participants;
  assert.equal(initialRunCalls, 1);
  assert.equal(initialParticipantCalls, 1);

  // Sharing the hub yields exactly one SSE/event subscription and one status observer.
  assert.equal(hub.counts.subscribe, 1);
  assert.equal(hub.counts.observeStatus, 1);
  assert.equal(hub.counts.activeEvents, 1);
  assert.equal(hub.counts.activeStatus, 1);

  // Plugin frames for other plugins are filtered out; a burst of coordination
  // frames produces one debounced refresh per consumer key, not per frame.
  hub.emit(pluginItem('other-plugin', { seq: 99, type: 'x', ts: 1 }));
  assert.equal(timers.active(), 0);
  for (let seq = 2; seq <= 6; seq += 1) {
    hub.emit(
      pluginItem(COORDINATION_PLUGIN_ID, {
        seq,
        type: 'participant.prompted',
        rootId: 'p_root',
        subjectId: 'p_child',
        data: { turnCount: seq },
        ts: 100 + seq,
      }),
    );
  }
  assert.equal(timers.active(), 2, 'one run debounce timer + one lineage debounce timer');
  // Events applied incrementally before the debounce fires.
  assert.equal(runStore.getState().events.length, 6);

  timers.advance(COORD_REFRESH_DEBOUNCE_MS);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(timers.active(), 0);
  assert.equal(counts.run, initialRunCalls + 1);
  assert.equal(counts.participants, initialParticipantCalls + 1);

  // Reconnect triggers the run store refresh immediately and the lineage
  // reload through the shared bridge debounce timer (single reconnect detector).
  hub.setConnected(true);
  assert.equal(timers.active(), 0);
  hub.setConnected(false);
  hub.setConnected(true);
  assert.equal(timers.active(), 1, 'reconnect debounces lineage reload once');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(counts.run, initialRunCalls + 2);
  timers.advance(COORD_REFRESH_DEBOUNCE_MS);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(counts.participants, initialParticipantCalls + 2);

  // Lineage snapshot is derived through the canonical selector.
  const expectedLineage = selectCoordinationLineage((await client.coordinationParticipants()).participants);
  const actual = lineageStore.getSnapshot();
  assert.deepEqual(
    [...actual.bySessionId.entries()].map(([sessionId, meta]) => [
      sessionId,
      meta.parentSessionId,
      meta.pendingAsks,
    ]),
    [...expectedLineage.bySessionId.entries()].map(([sessionId, meta]) => [
      sessionId,
      meta.parentSessionId,
      meta.pendingAsks,
    ]),
  );
  assert.deepEqual(
    [...actual.parentSessionBySessionId.entries()],
    [...expectedLineage.parentSessionBySessionId.entries()],
  );
  assert.deepEqual([...actual.blockedByRootId.entries()], [...expectedLineage.blockedByRootId.entries()]);

  // Releasing all consumers detaches the single subscription; retaining again reattaches once.
  releaseLineage();
  disconnectRun();
  runStore.dispose();
  assert.equal(hub.counts.activeEvents, 0);
  assert.equal(hub.counts.activeStatus, 0);
  const releaseAgain = bridge.retain();
  assert.equal(hub.counts.subscribe, 2);
  assert.equal(hub.counts.observeStatus, 2);
  releaseAgain();
  assert.equal(hub.counts.activeEvents, 0);
});

test('canonical selectors centralize pending, children, tone, and lineage semantics', () => {
  assert.equal(isPendingMessage(message()), true);
  assert.equal(isPendingMessage(message({ kind: 'escalation', status: 'delivered' })), true);
  assert.equal(isPendingMessage(message({ status: 'answered' })), false);
  assert.equal(isPendingMessage(message({ kind: 'notice' })), false);

  const messages = [
    message({ id: 'late', createdAt: 30 }),
    message({ id: 'answered', status: 'answered', createdAt: 5 }),
    message({ id: 'early', kind: 'escalation', createdAt: 10 }),
  ];
  assert.deepEqual(
    pendingMessages(messages).map((entry) => entry.id),
    ['early', 'late'],
  );
  assert.deepEqual(
    selectPendingInbox({ messages }).map((entry) => entry.id),
    ['early', 'late'],
  );
  // Store re-exports are the canonical selector functions, not local copies.
  assert.equal(storeSelectPendingInbox, selectPendingInbox);
  assert.equal(storeSelectChildrenByParent, selectChildrenByParent);

  const root = participant();
  const child = participant({ id: 'p_child', parentId: 'p_root', sessionId: 'ses_child', state: 'blocked' });
  const grandchild = participant({
    id: 'p_grand',
    parentId: 'p_child',
    sessionId: 'ses_grand',
    state: 'running',
  });
  const completedChild = participant({
    id: 'p_done',
    parentId: 'p_root',
    sessionId: 'ses_done',
    state: 'completed',
  });
  const participants = [
    root,
    child,
    grandchild,
    completedChild,
    { ...root, id: 'p_other', parentId: 'p_root' },
  ];
  const children = selectChildrenByParent(participants);
  assert.deepEqual(
    children.get('p_root')?.map((entry) => entry.id),
    ['p_child', 'p_done', 'p_other'],
  );
  assert.equal(countActiveDescendants('p_root', participants), 3);
  assert.equal(selectPendingCountByAddress(messages).get('agent:p_child'), 2);

  assert.equal(toneClass('info'), 'text-info');
  assert.equal(toneClass('success'), 'text-positive');
  assert.equal(toneClass('warning'), 'text-warning');
  assert.equal(toneClass('danger'), 'text-destructive');
  assert.equal(toneClass('neutral'), 'text-muted-foreground');

  const lineage = selectCoordinationLineage(participants);
  assert.equal(lineage.bySessionId.get('ses_child')?.parentSessionId, 'ses_origin');
  assert.equal(lineage.bySessionId.get('ses_child')?.pendingAsks, 1);
  assert.equal(lineage.parentSessionBySessionId.get('ses_grand'), 'ses_child');
  assert.equal(lineage.blockedByRootId.get('p_root'), 1);
});

test('store reducers keep canonical pending/children semantics on snapshots and live events', () => {
  const initial = createInitialCoordinationRunState('ses_origin');
  const loaded = applyCoordinationRunSnapshot(initial, snapshot());
  assert.equal(loaded.pendingAnswerCount, 1);
  assert.equal(selectPendingInbox(loaded).length, 1);
  const appended = applyCoordinationEvent(loaded, event(2));
  assert.equal(appended.events.length, 2);
  const parsed = parseCoordinationPluginEvent(
    pluginItem(COORDINATION_PLUGIN_ID, { seq: 3, type: 'x', ts: 4 }),
  );
  assert.equal(parsed?.seq, 3);
  assert.equal(parseCoordinationPluginEvent(pluginItem('other', { seq: 3, type: 'x', ts: 4 })), null);
});

test('coordination views import canonical selectors and do not reimplement them', () => {
  const viewFiles = [
    'run-view.tsx',
    'inbox-view.tsx',
    'participant-tree.tsx',
    'participant-detail-model.ts',
    'state-view.tsx',
    'lifecycle-timeline.tsx',
    'activity-view-parts.tsx',
    'message-card.tsx',
    'thread-header-pill.tsx',
    'message-target-chips.tsx',
  ];
  const root = new URL('../src/client/coordination/', import.meta.url);
  for (const file of viewFiles) {
    const source = readFileSync(new URL(file, root), 'utf8');
    if (file !== 'message-target-chips.tsx') {
      assert.match(source, /from '\.\/selectors\.ts'/, `${file} imports canonical coordination selectors`);
    }
    assert.doesNotMatch(
      source,
      /function\s+(?:isPendingMessage|toneClass|stateToneClass|selectChildrenByParent|selectPendingInbox|selectChannels)\b/,
      `${file} has no local selector copy`,
    );
    assert.doesNotMatch(
      source,
      /\(message\.kind === 'question' \|\| message\.kind === 'escalation'\)\s*&&\s*\(message\.status === 'pending' \|\| message\.status === 'delivered'\)/,
      `${file} does not reimplement the pending predicate`,
    );
  }
  const bridgeSource = readFileSync(new URL('event-bridge.ts', root), 'utf8');
  const storeSource = readFileSync(new URL('store.ts', root), 'utf8');
  assert.match(bridgeSource, /COORDINATION_PLUGIN_ID/, 'bridge filters via shared plugin id constant');
  assert.doesNotMatch(
    storeSource,
    /pluginId !== 'coordination'/,
    'store does not hardcode plugin id literal',
  );
  assert.doesNotMatch(storeSource, /COORD_REFRESH_DEBOUNCE_MS = 200/, 'debounce lives in constants');
  assert.doesNotMatch(
    readFileSync(new URL('message-target-chips.tsx', root), 'utf8'),
    /client\.coordinationRun\(/,
    'target chips read the shared store instead of direct fetch',
  );
});

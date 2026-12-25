/**
 * T09-03 parity for the two resource hooks migrated onto `useStreamLoader`:
 * `useAttention` and `useSessions` share snapshot buffering, lagged reloads,
 * stale-generation discard, and synchronous pane/adapter side-channel handling.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionRequest, Pane, Session, StreamItem } from '@dirijen/web-sdk';
import type { AttentionApi, BootstrapResponse } from '@dirijen/web-sdk/client';
import { Window } from 'happy-dom';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import type { EventHub } from '../src/client/hooks/event-hub.ts';
import { type AttentionState, useAttention } from '../src/client/hooks/use-attention.ts';
import { type SessionsClient, type SessionsState, useSessions } from '../src/client/hooks/use-sessions.ts';
import {
  clearShellOfflineCache,
  setShellOfflineCacheScope,
  shellOfflineCache,
} from '../src/client/lib/offline-cache.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const previous: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const descriptor = previous[key];
      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeHub {
  readonly hub: EventHub;
  readonly emit: (item: StreamItem) => void;
}

function fakeHub(): FakeHub {
  const listeners = new Set<(item: StreamItem) => void>();
  const statusListeners = new Set<() => void>();
  return {
    hub: {
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      observeStatus(listener) {
        statusListeners.add(listener);
        return () => {
          statusListeners.delete(listener);
        };
      },
      status: () => ({ connected: true, error: null, lastSeq: 0 }),
      recent: () => [],
      close() {
        listeners.clear();
        statusListeners.clear();
      },
    },
    emit(item) {
      for (const listener of [...listeners]) listener(item);
    },
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
  });
}

function attentionRequest(id: string): AttentionRequest {
  return {
    id,
    sessionId: 'ses_1',
    generation: 1,
    kind: 'permission',
    title: `Approve ${id}`,
    canDefer: false,
    createdAt: 1,
  };
}

function permissionItem(request: AttentionRequest): StreamItem {
  return {
    stream: 'agent',
    seq: 1,
    at: 1,
    sessionId: request.sessionId,
    adapterId: 'alpha',
    parentSessionId: null,
    event: { type: 'permission.request', request },
  };
}

function laggedItem(seq = 9): StreamItem {
  return {
    stream: 'runtime',
    seq,
    at: seq,
    sessionId: null,
    event: { type: 'stream.lagged', fromSeq: 1, toSeq: seq, missed: seq - 1 },
  };
}

interface AttentionProbeProps {
  readonly api: AttentionApi;
  readonly hub: EventHub;
  readonly onState: (state: AttentionState) => void;
}

function AttentionProbe({ api, hub, onState }: AttentionProbeProps) {
  const state = useAttention(api, hub, [], []);
  onState(state);
  return h('div', null, state.pending.map((request) => request.id).join(','));
}

interface SessionsProbeProps {
  readonly api: SessionsClient;
  readonly hub: EventHub;
  readonly onState: (state: SessionsState) => void;
}

function SessionsProbe({ api, hub, onState }: SessionsProbeProps) {
  const state = useSessions(api, hub);
  onState(state);
  return h(
    'div',
    null,
    [
      state.loading ? 'loading' : 'idle',
      state.sessions.map((session) => session.id).join(','),
      state.panes.map((entry) => entry.id).join(','),
    ].join('|'),
  );
}

function testSession(id: string): Session {
  return {
    id,
    adapterId: 'alpha',
    parentSessionId: null,
    cwd: '/workspace',
    title: id,
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 1,
    updatedAt: 1,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'defer',
    preAuthorize: null,
    workspaceId: 'ws_1',
    seen: true,
  } as Session;
}

test('useAttention shares stream-loader buffering, lagged reload, and stale-client discard', async () => {
  await withDom(async (win) => {
    const hub = fakeHub();
    const loads: Array<Deferred<AttentionRequest[]>> = [];
    const clientFor = (): AttentionApi => ({
      attention: () => {
        const pending = deferred<AttentionRequest[]>();
        loads.push(pending);
        return pending.promise;
      },
      answerAttention: async (requestId) => ({
        acceptance: 'accepted',
        requestId,
        sessionId: 'ses_1',
      }),
    });

    let latest!: AttentionState;
    const onState = (state: AttentionState): void => {
      latest = state;
    };

    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as never);
    try {
      const clientA = clientFor();
      await act(async () => {
        root.render(h(AttentionProbe, { api: clientA, hub: hub.hub, onState }));
      });
      assert.equal(loads.length, 1);

      // A live frame while loading is buffered, then replayed over the snapshot.
      const buffered = attentionRequest('req_buffered');
      await act(async () => {
        hub.emit(permissionItem(buffered));
      });
      await act(async () => {
        loads[0]?.resolve([attentionRequest('req_base')]);
      });
      await flush();
      assert.deepEqual(
        latest.pending.map((request) => request.id),
        ['req_base', 'req_buffered'],
      );

      // A lagged frame reloads the authoritative snapshot.
      await act(async () => {
        hub.emit(laggedItem());
      });
      assert.equal(loads.length, 2);

      // Switching clients starts a new generation; the old response is discarded.
      const clientB = clientFor();
      await act(async () => {
        root.render(h(AttentionProbe, { api: clientB, hub: hub.hub, onState }));
      });
      assert.equal(loads.length, 3);
      await act(async () => {
        loads[1]?.resolve([attentionRequest('req_stale')]);
      });
      await flush();
      assert.deepEqual(
        latest.pending.map((request) => request.id),
        ['req_base', 'req_buffered'],
        'stale client response never commits',
      );
      await act(async () => {
        loads[2]?.resolve([attentionRequest('req_fresh')]);
      });
      await flush();
      assert.deepEqual(
        latest.pending.map((request) => request.id),
        ['req_fresh'],
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});

test('useSessions boots via systemBootstrap, buffers reloads, and applies pane frames while loading', async () => {
  const scope = 'test-stream-loader-parity';
  setShellOfflineCacheScope(scope);
  await clearShellOfflineCache(scope);
  try {
    await withDom(async (win) => {
      const hub = fakeHub();
      let bootstrapCalls = 0;
      let legacyBootstrapCalls = 0;
      const boots: Array<Deferred<BootstrapResponse>> = [];
      const info = {
        name: 'test-web',
        version: '0.1.0',
        contractVersion: 2,
        startedAt: 1,
        cwd: '/workspace',
        turnTimeoutMs: 60_000,
        adapters: [],
      };
      const pane: Pane = {
        id: 'pane_1',
        name: 'Pair',
        sessionIds: ['ses_1'],
        createdAt: 1,
      };
      const client: SessionsClient = {
        info: async () => info,
        bootstrap: async () => {
          legacyBootstrapCalls += 1;
          throw new Error('legacy bootstrap should not be used when systemBootstrap exists');
        },
        systemBootstrap: () => {
          bootstrapCalls += 1;
          const pending = deferred<BootstrapResponse>();
          boots.push(pending);
          return pending.promise;
        },
        sessions: async () => [],
        session: async (id) => testSession(id),
        workspaces: async () => [],
        panes: async () => [],
        adapters: async () => [],
      };

      let latest!: SessionsState;
      const onState = (state: SessionsState): void => {
        latest = state;
      };

      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const root = createRoot(host as never);
      try {
        await act(async () => {
          root.render(h(SessionsProbe, { api: client, hub: hub.hub, onState }));
        });
        assert.equal(bootstrapCalls, 1);
        assert.equal(legacyBootstrapCalls, 0);
        assert.equal(latest.loading, true);

        await act(async () => {
          boots[0]?.resolve({
            info,
            sessions: [testSession('ses_1')],
            workspaces: [],
            panes: [pane],
          });
        });
        await flush();
        assert.equal(latest.loading, false);
        assert.deepEqual(
          latest.sessions.map((session) => session.id),
          ['ses_1'],
        );
        assert.deepEqual(
          latest.panes.map((entry) => entry.id),
          ['pane_1'],
        );

        // Lagged frame triggers the shared reload state machine.
        await act(async () => {
          hub.emit(laggedItem());
        });
        assert.equal(bootstrapCalls, 2);
        assert.equal(latest.loading, true);

        // Pane frames are live-only and apply immediately even while loading.
        await act(async () => {
          hub.emit({
            stream: 'pane',
            seq: 10,
            at: 10,
            sessionId: null,
            paneId: 'pane_1',
            event: { type: 'pane.deleted' },
          });
        });
        assert.deepEqual(latest.panes, []);

        await act(async () => {
          boots[1]?.resolve({
            info,
            sessions: [testSession('ses_2')],
            workspaces: [],
            panes: [pane],
          });
        });
        await flush();
        assert.equal(latest.loading, false);
        assert.deepEqual(
          latest.sessions.map((session) => session.id),
          ['ses_2'],
        );
        assert.deepEqual(latest.panes, [], 'stale boot pane snapshot cannot resurrect a deleted pane');
      } finally {
        await act(async () => {
          root.unmount();
        });
      }
    });
  } finally {
    setShellOfflineCacheScope(null);
    await clearShellOfflineCache(scope);
  }
});

test('useSessions paints the cached boot seed while systemBootstrap is pending, then network wins', async () => {
  const scope = 'test-stream-loader-seed';
  setShellOfflineCacheScope(scope);
  await clearShellOfflineCache(scope);
  try {
    await withDom(async (win) => {
      const hub = fakeHub();
      const info = {
        name: 'test-web',
        version: '0.1.0',
        contractVersion: 2,
        startedAt: 1,
        cwd: '/workspace',
        turnTimeoutMs: 60_000,
        adapters: [],
      };
      await shellOfflineCache().set('boot', {
        info,
        sessions: [testSession('ses_cached')],
        workspaces: [],
        panes: [],
      });
      const pending = deferred<BootstrapResponse>();
      const client: SessionsClient = {
        info: async () => info,
        bootstrap: async () => pending.promise,
        systemBootstrap: () => pending.promise,
        sessions: async () => [],
        session: async (id) => testSession(id),
        workspaces: async () => [],
        panes: async () => [],
        adapters: async () => [],
      };
      let latest!: SessionsState;
      const onState = (state: SessionsState): void => {
        latest = state;
      };
      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const root = createRoot(host as never);
      try {
        await act(async () => {
          root.render(h(SessionsProbe, { api: client, hub: hub.hub, onState }));
        });
        await flush();
        assert.equal(latest.loading, true);
        assert.deepEqual(
          latest.sessions.map((session) => session.id),
          ['ses_cached'],
        );

        await act(async () => {
          pending.resolve({
            info,
            sessions: [testSession('ses_network')],
            workspaces: [],
            panes: [],
          });
        });
        await flush();
        assert.equal(latest.loading, false);
        assert.deepEqual(
          latest.sessions.map((session) => session.id),
          ['ses_network'],
        );
      } finally {
        await act(async () => {
          root.unmount();
        });
      }
    });
  } finally {
    setShellOfflineCacheScope(null);
    await clearShellOfflineCache(scope);
  }
});

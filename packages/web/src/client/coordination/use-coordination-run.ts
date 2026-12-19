/**
 * Shared per-session run store hook. The Agents inspector, header pill, and
 * sidebar lineage share one store/SSE subscription per active session.
 */

import type { CoordWorkspaceDiffDto } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useOptionalApp } from '../hooks/app-context.tsx';
import {
  type CoordinationRunClient,
  type CoordinationRunState,
  CoordinationRunStore,
  createInitialCoordinationRunState,
} from './store.ts';

interface SharedEntry {
  readonly store: CoordinationRunStore;
  refs: number;
  unsubscribeEvents: (() => void) | null;
  unsubscribeStatus: (() => void) | null;
}

const sharedByClient = new WeakMap<object, Map<string, SharedEntry>>();

function mapFor(client: object): Map<string, SharedEntry> {
  let map = sharedByClient.get(client);
  if (map === undefined) {
    map = new Map();
    sharedByClient.set(client, map);
  }
  return map;
}

export interface CoordinationRunHook extends CoordinationRunState {
  readonly store: CoordinationRunStore | null;
  readonly refresh: () => Promise<void>;
  readonly replyMessage: (
    messageId: string,
    payload: { readonly answer?: string; readonly option?: string; readonly detail?: string },
  ) => Promise<void>;
  readonly sendInstruction: (
    input: Parameters<CoordinationRunClient['sendCoordinationMessage']>[0],
  ) => Promise<void>;
  readonly cancelParticipant: (
    id: string,
    body: { readonly reason?: string; readonly cascade?: boolean },
  ) => Promise<void>;
  readonly integrateParticipant: (
    id: string,
    body: Parameters<CoordinationRunClient['integrateCoordinationParticipant']>[1],
  ) => ReturnType<CoordinationRunClient['integrateCoordinationParticipant']>;
  readonly closeRun: (
    state: 'completed' | 'failed' | 'cancelled',
    opts?: { readonly cancelActive?: boolean; readonly reason?: string },
  ) => Promise<void>;
  readonly putStateEntry: (key: string, value: unknown, expectedVersion?: number) => Promise<void>;
  readonly deleteStateEntry: (key: string, expectedVersion?: number) => Promise<boolean>;
  readonly sendChannelMessage: (
    slug: string,
    body: string,
    opts?: {
      readonly kind?: 'notice' | 'instruction' | 'progress' | 'question';
      readonly meta?: Readonly<Record<string, unknown>>;
    },
  ) => Promise<void>;
  readonly fetchParticipantDiff: (
    participantId: string,
    opts?: { readonly stat?: boolean },
  ) => Promise<CoordWorkspaceDiffDto | null>;
  readonly loadOlder: () => Promise<number>;
}

const noopSubscribe = (): (() => void) => () => {};

export function useCoordinationRun(sessionId: string | undefined): CoordinationRunHook {
  const app = useOptionalApp();
  const [entry, setEntry] = useState<SharedEntry | null>(null);

  useEffect(() => {
    if (app === null || sessionId === undefined) {
      setEntry(null);
      return;
    }
    const map = mapFor(app.client);
    let shared = map.get(sessionId);
    if (shared === undefined) {
      const store = new CoordinationRunStore({
        sessionId,
        client: app.client,
      });
      shared = { store, refs: 0, unsubscribeEvents: null, unsubscribeStatus: null };
      map.set(sessionId, shared);
      shared.unsubscribeEvents = app.events.subscribe((item) => {
        if (item.stream === 'plugin' && item.pluginId === 'coordination') {
          shared?.store.handlePluginEvent(item);
        }
      });
      let wasConnected = app.events.status().connected;
      shared.unsubscribeStatus = app.events.observeStatus(() => {
        const connected = app.events.status().connected;
        const reconnected = connected && !wasConnected;
        wasConnected = connected;
        if (reconnected) {
          void shared?.store.refreshNow();
        }
      });
      void store.load();
    }
    shared.refs += 1;
    setEntry(shared);
    const current = shared;
    return () => {
      current.refs -= 1;
      if (current.refs <= 0) {
        current.unsubscribeStatus?.();
        current.unsubscribeEvents?.();
        current.store.dispose();
        map.delete(sessionId);
      }
    };
  }, [app, sessionId]);

  const store = entry?.store ?? null;
  const fallback = useState<CoordinationRunState>(() =>
    createInitialCoordinationRunState(sessionId ?? '', { loading: sessionId !== undefined }),
  )[0];

  const state = useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    () => store?.getState() ?? fallback,
    () => store?.getState() ?? fallback,
  );

  const refresh = useCallback(async () => {
    if (store !== null) await store.refreshNow();
  }, [store]);
  const replyMessage = useCallback(
    async (
      messageId: string,
      payload: { readonly answer?: string; readonly option?: string; readonly detail?: string },
    ) => {
      if (store !== null) await store.replyMessage(messageId, payload);
    },
    [store],
  );
  const sendInstruction = useCallback(
    async (input: Parameters<CoordinationRunClient['sendCoordinationMessage']>[0]) => {
      if (store !== null) await store.sendInstruction(input);
    },
    [store],
  );
  const cancelParticipant = useCallback(
    async (id: string, body: { readonly reason?: string; readonly cascade?: boolean }) => {
      if (store !== null) await store.cancelParticipant(id, body);
    },
    [store],
  );
  const integrateParticipant = useCallback(
    async (id: string, body: Parameters<CoordinationRunClient['integrateCoordinationParticipant']>[1]) => {
      if (store === null) {
        return { status: 'integrated' as const };
      }
      return store.integrateParticipant(id, body);
    },
    [store],
  );
  const closeRun = useCallback(
    async (
      nextState: 'completed' | 'failed' | 'cancelled',
      opts?: { readonly cancelActive?: boolean; readonly reason?: string },
    ) => {
      if (store !== null) await store.closeRun(nextState, opts);
    },
    [store],
  );
  const putStateEntry = useCallback(
    async (key: string, value: unknown, expectedVersion?: number) => {
      if (store !== null) await store.putStateEntry(key, value, expectedVersion);
    },
    [store],
  );
  const deleteStateEntry = useCallback(
    async (key: string, expectedVersion?: number) =>
      store === null ? false : store.deleteStateEntry(key, expectedVersion),
    [store],
  );
  const sendChannelMessage = useCallback(
    async (
      slug: string,
      body: string,
      opts?: {
        readonly kind?: 'notice' | 'instruction' | 'progress' | 'question';
        readonly meta?: Readonly<Record<string, unknown>>;
      },
    ) => {
      if (store !== null) await store.sendChannelMessage(slug, body, opts);
    },
    [store],
  );
  const fetchParticipantDiff = useCallback(
    async (participantId: string, opts?: { readonly stat?: boolean }) =>
      store === null ? null : store.fetchParticipantDiff(participantId, opts),
    [store],
  );
  const loadOlder = useCallback(async () => (store === null ? 0 : store.loadOlder()), [store]);

  return {
    ...state,
    store,
    refresh,
    replyMessage,
    sendInstruction,
    cancelParticipant,
    integrateParticipant,
    closeRun,
    putStateEntry,
    deleteStateEntry,
    sendChannelMessage,
    fetchParticipantDiff,
    loadOlder,
  };
}

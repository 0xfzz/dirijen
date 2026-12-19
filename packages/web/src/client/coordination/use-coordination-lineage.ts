/**
 * Shared read-only coordination lineage store for sidebar nesting and lightweight
 * badge counts: maps participant sessions to their virtual parent session and
 * compact row metadata, coalesced off the shared plugin SSE stream once per client.
 */

import type { CoordParticipantDto } from '@dirijen/web-sdk/client';
import { useEffect, useSyncExternalStore } from 'react';
import { useOptionalApp } from '../hooks/app-context.tsx';

type AppContextValue = NonNullable<ReturnType<typeof useOptionalApp>>;

export interface SessionCoordinationMeta {
  readonly participant: CoordParticipantDto;
  readonly parentSessionId: string | null;
  readonly pendingAsks: number;
}

export interface CoordinationLineage {
  readonly bySessionId: ReadonlyMap<string, SessionCoordinationMeta>;
  readonly parentSessionBySessionId: ReadonlyMap<string, string>;
  readonly blockedByRootId: ReadonlyMap<string, number>;
}

const EMPTY_LINEAGE: CoordinationLineage = {
  bySessionId: new Map(),
  parentSessionBySessionId: new Map(),
  blockedByRootId: new Map(),
};

function computeLineage(participants: readonly CoordParticipantDto[]): CoordinationLineage {
  const byId = new Map(participants.map((participant) => [participant.id, participant]));
  const bySessionId = new Map<string, SessionCoordinationMeta>();
  const parentSessionBySessionId = new Map<string, string>();
  const pendingByAddress = new Map<string, number>();
  const blockedByRootId = new Map<string, number>();
  for (const participant of participants) {
    if (participant.state !== 'blocked') continue;
    pendingByAddress.set(participant.address, (pendingByAddress.get(participant.address) ?? 0) + 1);
    blockedByRootId.set(participant.rootId, (blockedByRootId.get(participant.rootId) ?? 0) + 1);
  }
  for (const participant of participants) {
    if (participant.sessionId === null) continue;
    const parentParticipant = participant.parentId !== null ? byId.get(participant.parentId) : undefined;
    const parentSessionId =
      parentParticipant?.sessionId !== undefined && parentParticipant.sessionId !== null
        ? parentParticipant.sessionId
        : null;
    bySessionId.set(participant.sessionId, {
      participant,
      parentSessionId,
      pendingAsks: pendingByAddress.get(participant.address) ?? 0,
    });
    if (parentSessionId !== null && parentSessionId !== participant.sessionId) {
      parentSessionBySessionId.set(participant.sessionId, parentSessionId);
    }
  }
  return { bySessionId, parentSessionBySessionId, blockedByRootId };
}

class CoordinationLineageStore {
  private readonly app: AppContextValue;
  private snapshot: CoordinationLineage = EMPTY_LINEAGE;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeEvents: (() => void) | null = null;
  private unsubscribeStatus: (() => void) | null = null;
  private refs = 0;

  constructor(app: AppContextValue) {
    this.app = app;
  }

  getSnapshot = (): CoordinationLineage => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  retain(): () => void {
    this.refs += 1;
    if (this.refs === 1) {
      void this.load();
      this.unsubscribeEvents = this.app.events.subscribe((item) => {
        if (item.stream === 'plugin' && item.pluginId === 'coordination') {
          this.schedule();
        }
      });
      let wasConnected = this.app.events.status().connected;
      this.unsubscribeStatus = this.app.events.observeStatus(() => {
        const connected = this.app.events.status().connected;
        const reconnected = connected && !wasConnected;
        wasConnected = connected;
        if (reconnected) {
          this.schedule();
        }
      });
    }
    return () => {
      this.refs -= 1;
      if (this.refs <= 0) {
        this.refs = 0;
        if (this.timer !== null) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        this.unsubscribeStatus?.();
        this.unsubscribeStatus = null;
        this.unsubscribeEvents?.();
        this.unsubscribeEvents = null;
      }
    };
  }

  private schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.load();
    }, 200);
  }

  private async load(): Promise<void> {
    try {
      const result = await this.app.client.coordinationParticipants();
      this.snapshot = computeLineage(result.participants ?? []);
      for (const listener of this.listeners) listener();
    } catch {
      // Best-effort enrichment.
    }
  }
}

const storesByClient = new WeakMap<object, CoordinationLineageStore>();

function storeFor(app: AppContextValue | null): CoordinationLineageStore | null {
  if (app === null) return null;
  let store = storesByClient.get(app.client);
  if (store === undefined) {
    store = new CoordinationLineageStore(app);
    storesByClient.set(app.client, store);
  }
  return store;
}

export function useCoordinationLineage(): CoordinationLineage {
  const app = useOptionalApp();
  const store = storeFor(app);

  useEffect(() => {
    if (store === null) return;
    return store.retain();
  }, [store]);

  return useSyncExternalStore(
    (listener) => (store !== null ? store.subscribe(listener) : () => {}),
    () => (store !== null ? store.getSnapshot() : EMPTY_LINEAGE),
    () => EMPTY_LINEAGE,
  );
}

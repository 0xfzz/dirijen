/**
 * Read-only coordination lineage store derived from the shared coordination
 * event bridge. One snapshot lists participants for sidebar nesting and badge
 * counts; lineage maps come from canonical selectors rather than a second
 * copy of the derivation logic.
 */

import type { CoordinationApi } from '@dirijen/web-sdk/client';
import type { CoordinationEventBridge } from './event-bridge.ts';
import {
  type CoordinationLineage,
  EMPTY_COORDINATION_LINEAGE,
  selectCoordinationLineage,
} from './selectors.ts';

export interface CoordinationLineageStoreOptions {
  readonly client: Pick<CoordinationApi, 'coordinationParticipants'>;
  readonly bridge: CoordinationEventBridge;
  readonly debounceKey?: string | undefined;
}

export class CoordinationLineageStore {
  readonly #client: Pick<CoordinationApi, 'coordinationParticipants'>;
  readonly #bridge: CoordinationEventBridge;
  readonly #debounceKey: string;
  readonly #listeners = new Set<() => void>();
  #snapshot: CoordinationLineage = EMPTY_COORDINATION_LINEAGE;
  #refs = 0;
  #releaseBridge: (() => void) | null = null;
  #unsubscribeEvents: (() => void) | null = null;
  #unsubscribeReconnect: (() => void) | null = null;

  constructor(options: CoordinationLineageStoreOptions) {
    this.#client = options.client;
    this.#bridge = options.bridge;
    this.#debounceKey = options.debounceKey ?? 'lineage';
  }

  getSnapshot = (): CoordinationLineage => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  retain(): () => void {
    this.#refs += 1;
    if (this.#refs === 1) {
      this.#releaseBridge = this.#bridge.retain();
      this.#unsubscribeEvents = this.#bridge.subscribePluginEvents(() => {
        this.#schedule();
      });
      this.#unsubscribeReconnect = this.#bridge.subscribeReconnect(() => {
        this.#schedule();
      });
      void this.#load();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#refs -= 1;
      if (this.#refs > 0) return;
      this.#refs = 0;
      this.#bridge.cancelDebounced(this.#debounceKey);
      this.#unsubscribeReconnect?.();
      this.#unsubscribeReconnect = null;
      this.#unsubscribeEvents?.();
      this.#unsubscribeEvents = null;
      this.#releaseBridge?.();
      this.#releaseBridge = null;
    };
  }

  #schedule(): void {
    this.#bridge.scheduleDebounced(this.#debounceKey, () => {
      void this.#load();
    });
  }

  async #load(): Promise<void> {
    try {
      const result = await this.#client.coordinationParticipants();
      this.#snapshot = selectCoordinationLineage(result.participants ?? []);
      for (const listener of [...this.#listeners]) listener();
    } catch {
      // Best-effort enrichment.
    }
  }
}

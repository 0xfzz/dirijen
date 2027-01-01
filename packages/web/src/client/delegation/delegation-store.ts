/**
 * One snapshot of delegations for transcript cards and sidebar badges, reloaded
 * from the shared coordination event bridge.
 */
import type { DelegationDto, Session } from '@dirijen/web-sdk';
import type { DelegationApi, SessionApi } from '@dirijen/web-sdk/client';
import type { CoordinationEventBridge } from '../coordination/event-bridge.ts';
import { sessionListTitle } from '../sidebar/session-title.ts';

export interface DelegationSessionInfo {
  readonly title: string;
  readonly cwd: string;
  readonly adapterId: string;
}

export interface DelegationSnapshot {
  readonly delegations: readonly DelegationDto[];
  /** Names for the chats at either end. */
  readonly sessions: ReadonlyMap<string, DelegationSessionInfo>;
}

export const EMPTY_DELEGATION_SNAPSHOT: DelegationSnapshot = { delegations: [], sessions: new Map() };

export type DelegationStoreClient = Pick<DelegationApi, 'delegations'> &
  Partial<Pick<SessionApi, 'sessions'>>;

const DEBOUNCE_KEY = 'delegations';

const infoOf = (session: Session): DelegationSessionInfo => ({
  title: sessionListTitle(session),
  cwd: session.cwd,
  adapterId: session.adapterId,
});

export class DelegationStore {
  readonly #client: DelegationStoreClient;
  readonly #bridge: CoordinationEventBridge;
  readonly #listeners = new Set<() => void>();
  #snapshot: DelegationSnapshot = EMPTY_DELEGATION_SNAPSHOT;
  #refs = 0;
  #loads = 0;
  #release: (() => void) | null = null;

  constructor(client: DelegationStoreClient, bridge: CoordinationEventBridge) {
    this.#client = client;
    this.#bridge = bridge;
  }

  getSnapshot = (): DelegationSnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  retain(): () => void {
    this.#refs += 1;
    if (this.#refs === 1) this.#attach();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#refs -= 1;
      if (this.#refs > 0) return;
      this.#release?.();
      this.#release = null;
    };
  }

  /** Reload now, after an action of the person's own. */
  async refresh(): Promise<void> {
    this.#loads += 1;
    const load = this.#loads;
    try {
      const { delegations } = await this.#client.delegations();
      const sessions = await this.#namesFor(delegations);
      // A slower, older load must not overwrite a newer one.
      if (load !== this.#loads) return;
      this.#snapshot = { delegations, sessions };
      for (const listener of this.#listeners) listener();
    } catch {
      // Keep what is shown; the next event or reconnect reloads.
    }
  }

  #attach(): void {
    const releaseBridge = this.#bridge.retain();
    const reload = (): void => {
      this.#bridge.scheduleDebounced(DEBOUNCE_KEY, () => {
        void this.refresh();
      });
    };
    const offEvents = this.#bridge.subscribePluginEvents((item) => {
      if (item.event.type === 'delegation.updated') reload();
    });
    const offReconnect = this.#bridge.subscribeReconnect(reload);
    this.#release = () => {
      this.#bridge.cancelDebounced(DEBOUNCE_KEY);
      offEvents();
      offReconnect();
      releaseBridge();
    };
    void this.refresh();
  }

  async #namesFor(
    delegations: readonly DelegationDto[],
  ): Promise<ReadonlyMap<string, DelegationSessionInfo>> {
    const known = this.#snapshot.sessions;
    const missing = delegations.some(
      (task) => !known.has(task.sourceSessionId) || !known.has(task.targetSessionId),
    );
    if (!missing || this.#client.sessions === undefined) return known;
    const listed = await this.#client.sessions();
    return new Map(listed.map((session) => [session.id, infoOf(session)]));
  }
}

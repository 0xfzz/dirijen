/**
 * The stored delegations and everyone who hears about a change to one.
 */

import { errorMessage } from '@dirijen/protocol';
import { CoordError } from '../types.ts';
import { isOpenDelegation, nextDelegationState } from './state.ts';
import type {
  Delegation,
  DelegationEvent,
  DelegationHooks,
  DelegationPatch,
  DelegationStore,
} from './types.ts';

export interface DelegationRecordsOptions {
  readonly store: DelegationStore;
  readonly hooks: DelegationHooks | undefined;
  readonly now: () => number;
  readonly warn: (message: string) => void;
}

export interface DelegationRecords {
  require(id: string): Delegation;
  /** A new task: stored, then announced. */
  add(delegation: Delegation): Promise<void>;
  save(id: string, patch: DelegationPatch, updatedAt?: number): Delegation;
  /** Apply one event if the lifecycle allows it from the stored state. */
  apply(id: string, event: DelegationEvent, patch: DelegationPatch): Promise<Delegation>;
  subscribe(listener: (delegation: Delegation) => void): () => void;
  close(): void;
}

export function createDelegationRecords(opts: DelegationRecordsOptions): DelegationRecords {
  const { store, hooks, now, warn } = opts;
  const listeners = new Set<(delegation: Delegation) => void>();

  const require = (id: string): Delegation => {
    const found = store.getDelegation(id);
    if (found === null) throw new CoordError('PARTICIPANT_NOT_FOUND', `no delegation '${id}'`);
    return found;
  };

  const notify = (delegation: Delegation): void => {
    for (const listener of listeners) {
      try {
        listener(delegation);
      } catch (error) {
        warn(`[coordination] delegation listener failed: ${errorMessage(error)}`);
      }
    }
  };

  /** A plugin's hook must not be able to stop a task from moving. */
  const runHook = async (name: string, hook: (() => Promise<void>) | undefined): Promise<void> => {
    try {
      await hook?.();
    } catch (error) {
      warn(`[coordination] ${name} hook failed: ${errorMessage(error)}`);
    }
  };

  const save = (id: string, patch: DelegationPatch, updatedAt = now()): Delegation => {
    store.updateDelegation(id, patch, updatedAt);
    const saved = require(id);
    notify(saved);
    return saved;
  };

  return {
    require,
    async add(delegation) {
      store.insertDelegation(delegation);
      notify(delegation);
      await runHook('delegation.created', async () => hooks?.afterDelegationCreated?.({ delegation }));
    },
    save,
    async apply(id, event, patch) {
      const current = require(id);
      const state = nextDelegationState(current.state, event);
      if (state === null) return current;
      const saved = save(id, { ...patch, state });
      if (!isOpenDelegation(state)) {
        await runHook('delegation.settled', async () => hooks?.onDelegationSettled?.({ delegation: saved }));
      }
      return saved;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => listeners.clear(),
  };
}

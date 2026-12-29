import { afterEach, describe, expect, test } from 'bun:test';
import { createAquariumStore } from '../src/aquarium-store.ts';
import type { AquariumSaveStatus } from '../src/aquarium-store.ts';
import { AQUARIUM_STORAGE_KEY, DEFAULT_AQUARIUM_SETTINGS } from '../src/shared.ts';
import type { AquariumWorldSnapshot } from '../src/simulation.ts';

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

const stores: Array<ReturnType<typeof createAquariumStore>> = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
});

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function activeStore(
  set: (snapshot: AquariumWorldSnapshot) => Promise<void> | void,
  now?: () => number,
): ReturnType<typeof createAquariumStore> {
  const store = createAquariumStore({ ...(now ? { now } : {}) });
  stores.push(store);
  store.attachStorage(
    {
      getSync: () => undefined,
      set: (_key, value) => set(value as AquariumWorldSnapshot),
    },
    DEFAULT_AQUARIUM_SETTINGS,
  );
  store.acquireWorld(Symbol('viewport'), 500, 100, DEFAULT_AQUARIUM_SETTINGS);
  return store;
}

async function drainMicrotasks(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

describe('aquarium persistence hardening', () => {
  test('bounds the queue, catches rejection, and writes the newest snapshot after recovery', async () => {
    const first = deferred();
    const writes: AquariumWorldSnapshot[] = [];
    const memory = new Map<string, unknown>();
    const store = activeStore((snapshot) => {
      writes.push(snapshot);
      if (snapshot.savedAt === 100) return first.promise;
      memory.set(AQUARIUM_STORAGE_KEY, snapshot);
      return undefined;
    });
    const statuses: AquariumSaveStatus[] = [];
    store.subscribeSaveStatus((status) => statuses.push(status));

    store.flush(100);
    store.flush(200);
    store.flush(300);
    expect(writes.map(({ savedAt }) => savedAt)).toEqual([100]);
    expect(store.getSaveStatus().state).toBe('saving');

    first.reject(new Error('storage refused the first snapshot'));
    await drainMicrotasks();
    expect(store.getSaveStatus().state).toBe('saved');
    expect(writes.map(({ savedAt }) => savedAt)).toEqual([100, 300]);
    expect((memory.get(AQUARIUM_STORAGE_KEY) as AquariumWorldSnapshot).savedAt).toBe(300);
    expect(statuses.some((status) => status.state === 'error' && status.message.includes('storage refused'))).toBe(
      true,
    );
  });

  test('sync throws and rejected promises produce handled error status and allow retry', async () => {
    let attempts = 0;
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on('unhandledRejection', onUnhandled);
    try {
      const store = activeStore(() => {
        attempts += 1;
        if (attempts === 1) throw new Error('sync quota failure');
        if (attempts === 2) return Promise.reject(new Error('async quota failure'));
        return undefined;
      });
      const statuses: AquariumSaveStatus[] = [];
      store.subscribeSaveStatus((status) => statuses.push(status));

      store.flush(1);
      expect(store.getSaveStatus()).toMatchObject({ state: 'error', message: 'sync quota failure' });
      store.flush(2);
      await drainMicrotasks();
      expect(store.getSaveStatus()).toMatchObject({ state: 'error', message: 'async quota failure' });
      store.flush(3);
      await drainMicrotasks();
      expect(store.getSaveStatus().state).toBe('saved');
      expect(attempts).toBe(3);
      expect(unhandled).toEqual([]);
      expect(statuses.filter((status) => status.state === 'error')).toHaveLength(2);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('a newer serialization failure is not masked by an older write succeeding', async () => {
    const first = deferred();
    const writes: number[] = [];
    const store = activeStore((snapshot) => {
      writes.push(snapshot.savedAt);
      return first.promise;
    });
    store.flush(100);
    const world = store.getWorld();
    if (world === null) throw new Error('test world must be active');
    Object.defineProperty(world, 'plants', {
      get: () => {
        throw new Error('newest snapshot could not serialize');
      },
    });

    store.flush(200);
    expect(store.getSaveStatus()).toMatchObject({
      state: 'error',
      message: 'newest snapshot could not serialize',
    });
    first.resolve();
    await drainMicrotasks();
    expect(store.getSaveStatus()).toMatchObject({
      state: 'error',
      message: 'newest snapshot could not serialize',
    });
    expect(writes).toEqual([100]);
  });

  test('dispose retains the final serialized write and unsubscribes persistence listeners', async () => {
    const first = deferred();
    const writes: number[] = [];
    const store = activeStore((snapshot) => {
      writes.push(snapshot.savedAt);
      return snapshot.savedAt === 100 ? first.promise : undefined;
    }, () => 300);
    let notifications = 0;
    const unsubscribe = store.subscribeSaveStatus(() => {
      notifications += 1;
    });
    unsubscribe();
    store.subscribeSaveStatus(() => {
      notifications += 1;
    });

    store.flush(100);
    store.dispose();
    expect(notifications).toBe(1);
    first.resolve();
    await drainMicrotasks();
    expect(writes).toEqual([100, 300]);
    expect(store.getSaveStatus().state).toBe('saved');
  });
});

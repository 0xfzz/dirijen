import { describe, expect, test } from 'bun:test';
import { createAquariumStore } from '../src/aquarium-store.ts';
import { type AquariumStoragePort, DEFAULT_AQUARIUM_SETTINGS } from '../src/shared.ts';
import type { AquariumWorldSnapshot } from '../src/simulation.ts';

interface ControlledWrite {
  readonly snapshot: AquariumWorldSnapshot;
  readonly resolve: () => void;
  readonly reject: (reason: Error) => void;
}

function createControlledStorage(): { port: AquariumStoragePort; writes: ControlledWrite[] } {
  const writes: ControlledWrite[] = [];
  return {
    writes,
    port: {
      getSync: () => undefined,
      set: (_key, value) =>
        new Promise<void>((resolve, reject) => {
          writes.push({ snapshot: value as AquariumWorldSnapshot, resolve, reject });
        }),
    },
  };
}

async function settleWrite(write: ControlledWrite, error?: Error): Promise<void> {
  if (error) write.reject(error);
  else write.resolve();
  await Promise.resolve();
}

describe('aquarium persistence lifecycle', () => {
  test('keeps one write in flight and coalesces queued flushes to the latest snapshot', async () => {
    const store = createAquariumStore();
    const { port, writes } = createControlledStorage();
    store.attachStorage(port);
    const world = store.acquireWorld(Symbol('viewport'), 500, 100, DEFAULT_AQUARIUM_SETTINGS);
    const first = world.creatures[0];
    if (!first) throw new Error('expected a creature');

    store.flush(1_000);
    expect(writes).toHaveLength(1);
    expect(store.getSaveStatus()).toEqual({ state: 'saving' });

    first.hunger = 20;
    store.flush(2_000);
    first.hunger = 30;
    store.flush(3_000);
    expect(writes).toHaveLength(1);

    const firstWrite = writes[0];
    if (!firstWrite) throw new Error('expected the first write');
    await settleWrite(firstWrite);
    expect(writes).toHaveLength(2);
    expect(writes[1]?.snapshot.savedAt).toBe(3_000);
    expect(writes[1]?.snapshot.creatures[0]?.hunger).toBe(30);
    expect(store.getSaveStatus()).toEqual({ state: 'saving' });

    const latestWrite = writes[1];
    if (!latestWrite) throw new Error('expected the coalesced write');
    await settleWrite(latestWrite);
    expect(writes).toHaveLength(2);
    expect(store.getSaveStatus()).toEqual({ state: 'saved' });

    store.dispose();
    const finalWrite = writes.at(-1);
    if (finalWrite) await settleWrite(finalWrite);
  });

  test('retains the newest failure when an older write settles and retries a later save', async () => {
    const store = createAquariumStore();
    const { port, writes } = createControlledStorage();
    store.attachStorage(port);
    const world = store.acquireWorld(Symbol('viewport'), 500, 100, DEFAULT_AQUARIUM_SETTINGS);
    const creaturesDescriptor = Object.getOwnPropertyDescriptor(world, 'creatures');
    if (!creaturesDescriptor) throw new Error('expected a creatures descriptor');

    store.flush(1_000);
    Object.defineProperty(world, 'creatures', {
      configurable: true,
      get: () => {
        throw new Error('snapshot serialization failed');
      },
    });
    store.flush(2_000);
    expect(store.getSaveStatus()).toEqual({ state: 'error', message: 'snapshot serialization failed' });

    const oldWrite = writes[0];
    if (!oldWrite) throw new Error('expected the older in-flight write');
    await settleWrite(oldWrite);
    expect(store.getSaveStatus()).toEqual({ state: 'error', message: 'snapshot serialization failed' });

    Object.defineProperty(world, 'creatures', creaturesDescriptor);
    store.flush(3_000);
    const failedWrite = writes[1];
    if (!failedWrite) throw new Error('expected the retry write');
    await settleWrite(failedWrite, new Error('storage write failed'));
    expect(store.getSaveStatus()).toEqual({ state: 'error', message: 'storage write failed' });

    store.flush(4_000);
    expect(store.getSaveStatus()).toEqual({ state: 'saving' });
    const recoveredWrite = writes[2];
    if (!recoveredWrite) throw new Error('expected the recovery write');
    await settleWrite(recoveredWrite);
    expect(store.getSaveStatus()).toEqual({ state: 'saved' });

    store.dispose();
    const finalWrite = writes.at(-1);
    if (finalWrite) await settleWrite(finalWrite);
  });

  test('reports restore failures while retaining a usable world and one hydration attempt', () => {
    for (const hydrateLazily of [true, false]) {
      const store = createAquariumStore();
      let reads = 0;
      const port: AquariumStoragePort = {
        getSync: () => {
          reads += 1;
          throw new Error('restore unavailable');
        },
        set: () => {},
      };

      if (hydrateLazily) store.attachStorage(port);
      const world = store.acquireWorld(Symbol('viewport'), 500, 100, DEFAULT_AQUARIUM_SETTINGS);
      if (!hydrateLazily) store.attachStorage(port);

      expect(world.creatures.length).toBeGreaterThan(0);
      expect(store.getSaveStatus()).toEqual({ state: 'error', message: 'restore unavailable' });
      store.acquireWorld(Symbol('second-viewport'), 500, 100, DEFAULT_AQUARIUM_SETTINGS);
      expect(reads).toBe(1);
      store.flush();
      expect(store.getSaveStatus()).toEqual({ state: 'saved' });
      store.dispose();
    }
  });
});

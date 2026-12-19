import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePluginManifest } from '@dirijen/web-sdk';
import { lintPluginUi } from '@dirijen/web-sdk/dev';
import {
  acquireSharedAquariumWorld,
  attachAquariumStorage,
  dropSharedPellet,
  flushAquariumSnapshot,
  releaseAquariumViewport,
  resetSharedAquariumForTest,
} from '../src/aquarium-store.ts';
import {
  AQUARIUM_STORAGE_KEY,
  type AquariumStoragePort,
  DEFAULT_AQUARIUM_SETTINGS,
  resolveAquariumSettings,
} from '../src/shared.ts';
import {
  createAquariumWorld,
  dropPellet,
  HUNGRY_THRESHOLD,
  MAX_PELLETS,
  PLANT_COUNT,
  restoreAquariumSnapshot,
  seabedY,
  serializeAquariumSnapshot,
  sprinklePellets,
  stepAquariumWorld,
  syncAquariumPopulation,
  waterSurfaceY,
} from '../src/simulation.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function deterministicRng(seed = 0.42): () => number {
  let state = seed;
  return () => {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };
}

describe('aquarium plugin', () => {
  test('manifest validates cleanly, UI lint passes, and dist artifacts exist', () => {
    const manifestRaw = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8'));
    expect(validatePluginManifest(manifestRaw)).toEqual([]);

    const lint = lintPluginUi({ root: PLUGIN_ROOT });
    expect(lint).toEqual({ ok: true, violations: [] });

    expect(existsSync(join(PLUGIN_ROOT, 'dist', 'client.js'))).toBe(true);
    expect(existsSync(join(PLUGIN_ROOT, 'dist', 'styles.css'))).toBe(true);
  });

  test('clamps and normalizes settings safely', () => {
    expect(resolveAquariumSettings(undefined)).toEqual(DEFAULT_AQUARIUM_SETTINGS);
    expect(
      resolveAquariumSettings({
        enabled: false,
        fishCount: 99,
        crabCount: -3,
        jellyfishCount: 15,
        seahorseCount: 12,
        hungerRate: 9,
        activitySpeed: 0.05,
        waterOpacity: 1.5,
        targetFps: 120,
        showHungerIndicators: false,
      }),
    ).toEqual({
      enabled: false,
      fishCount: 18,
      crabCount: 0,
      jellyfishCount: 8,
      seahorseCount: 6,
      hungerRate: 3,
      activitySpeed: 0.4,
      waterOpacity: 0.85,
      targetFps: 60,
      showHungerIndicators: false,
    });
  });

  test('spawns all four bigger species, lush sea plants, and reconciles counts dynamically', () => {
    const world = createAquariumWorld(640, 110, DEFAULT_AQUARIUM_SETTINGS, deterministicRng());
    const fish = world.creatures.filter((c) => c.species === 'fish');
    const crabs = world.creatures.filter((c) => c.species === 'crab');
    const jellies = world.creatures.filter((c) => c.species === 'jellyfish');
    const seahorses = world.creatures.filter((c) => c.species === 'seahorse');

    expect(fish).toHaveLength(DEFAULT_AQUARIUM_SETTINGS.fishCount);
    expect(crabs).toHaveLength(DEFAULT_AQUARIUM_SETTINGS.crabCount);
    expect(jellies).toHaveLength(DEFAULT_AQUARIUM_SETTINGS.jellyfishCount);
    expect(seahorses).toHaveLength(DEFAULT_AQUARIUM_SETTINGS.seahorseCount);
    expect(world.plants).toHaveLength(PLANT_COUNT);

    const plantKinds = new Set(world.plants.map((p) => p.kind));
    expect(plantKinds).toEqual(new Set(['kelp', 'seagrass', 'coral', 'anemone', 'fan', 'mossrock']));

    for (const c of world.creatures) {
      expect(c.size).toBeGreaterThanOrEqual(1.0);
    }

    for (const crab of crabs) {
      expect(crab.y).toBeCloseTo(seabedY(110) - 5 * crab.size, 3);
    }

    syncAquariumPopulation(world, {
      ...DEFAULT_AQUARIUM_SETTINGS,
      fishCount: 2,
      crabCount: 3,
      jellyfishCount: 1,
      seahorseCount: 4,
    });
    expect(world.creatures.filter((c) => c.species === 'fish')).toHaveLength(2);
    expect(world.creatures.filter((c) => c.species === 'crab')).toHaveLength(3);
    expect(world.creatures.filter((c) => c.species === 'jellyfish')).toHaveLength(1);
    expect(world.creatures.filter((c) => c.species === 'seahorse')).toHaveLength(4);
  });

  test('creatures grow hungry over time and enter hungry state without food', () => {
    const settings = {
      ...DEFAULT_AQUARIUM_SETTINGS,
      fishCount: 1,
      crabCount: 1,
      jellyfishCount: 1,
      seahorseCount: 1,
      hungerRate: 2.5,
    };
    const world = createAquariumWorld(400, 100, settings, deterministicRng());
    for (const c of world.creatures) c.hunger = 10;

    for (let i = 0; i < 600; i++) {
      stepAquariumWorld(world, 0.05, settings);
    }

    for (const c of world.creatures) {
      expect(c.hunger).toBeGreaterThanOrEqual(HUNGRY_THRESHOLD);
      expect(c.state).toBe('hungry');
    }
  });

  test('hungry fish, crabs, jellyfish, and seahorses detect and eat dropped pellets', () => {
    const settings = {
      ...DEFAULT_AQUARIUM_SETTINGS,
      fishCount: 1,
      crabCount: 1,
      jellyfishCount: 1,
      seahorseCount: 1,
    };
    const world = createAquariumWorld(520, 110, settings, deterministicRng());
    const [fish] = world.creatures.filter((c) => c.species === 'fish');
    const [crab] = world.creatures.filter((c) => c.species === 'crab');
    const [jelly] = world.creatures.filter((c) => c.species === 'jellyfish');
    const [seahorse] = world.creatures.filter((c) => c.species === 'seahorse');

    fish.hunger = 80;
    fish.x = 70;
    fish.y = 50;

    jelly.hunger = 80;
    jelly.x = 190;
    jelly.y = 55;

    seahorse.hunger = 80;
    seahorse.x = 300;
    seahorse.y = 54;

    crab.hunger = 80;
    crab.x = 420;
    const floor = seabedY(110);

    // Drop pellets near each creature so they first forage, then eat.
    dropPellet(world, 110, 50, 1);
    dropPellet(world, 225, 52, 1);
    dropPellet(world, 330, 54, 1);
    dropPellet(world, 460, floor - 4, 1);

    expect(world.pellets).toHaveLength(4);
    expect(world.ripples.length).toBeGreaterThanOrEqual(1);

    stepAquariumWorld(world, 0.04, settings);
    expect(fish.state).toBe('foraging');
    expect(crab.state).toBe('foraging');
    expect(jelly.state).toBe('foraging');
    expect(seahorse.state).toBe('foraging');

    let fishAte = false;
    let crabAte = false;
    let jellyAte = false;
    let seahorseAte = false;
    for (let i = 0; i < 140; i++) {
      stepAquariumWorld(world, 0.05, settings);
      if (fish.state === 'eating') fishAte = true;
      if (crab.state === 'eating') crabAte = true;
      if (jelly.state === 'eating') jellyAte = true;
      if (seahorse.state === 'eating') seahorseAte = true;
    }

    expect(fishAte).toBe(true);
    expect(crabAte).toBe(true);
    expect(jellyAte).toBe(true);
    expect(seahorseAte).toBe(true);
    expect(world.pellets).toHaveLength(0);
    expect(fish.hunger).toBeLessThan(80);
    expect(crab.hunger).toBeLessThan(80);
    expect(jelly.hunger).toBeLessThan(80);
    expect(seahorse.hunger).toBeLessThan(80);
  });

  test('shares world state continuously across session switches and persists snapshots', () => {
    resetSharedAquariumForTest();
    const memory = new Map<string, unknown>();
    const port: AquariumStoragePort = {
      getSync: <T = unknown>(key: string) => memory.get(key) as T | undefined,
      set: (key, value) => {
        memory.set(key, value);
      },
    };
    attachAquariumStorage(port);

    const sessionA = Symbol('session-a');
    const worldA = acquireSharedAquariumWorld(sessionA, 720, 110, DEFAULT_AQUARIUM_SETTINGS);
    worldA.creatures[0].hunger = 88;
    dropSharedPellet(360, 40, 720, 110, 2);
    const firstFishId = worldA.creatures[0].id;
    const plantIds = worldA.plants.map((p) => p.id);

    // Switching from session A to session B keeps the exact same living world and pellets.
    releaseAquariumViewport(sessionA);
    const sessionB = Symbol('session-b');
    const worldB = acquireSharedAquariumWorld(sessionB, 720, 110, DEFAULT_AQUARIUM_SETTINGS);

    expect(worldB).toBe(worldA);
    expect(worldB.creatures[0].id).toBe(firstFishId);
    expect(worldB.creatures[0].hunger).toBeCloseTo(88, 2);
    expect(worldB.pellets).toHaveLength(2);
    expect(worldB.plants.map((p) => p.id)).toEqual(plantIds);

    // Flushing & restoring onto a fresh store (e.g. page reload) preserves hunger, flora, and pellets.
    flushAquariumSnapshot();
    const savedRaw = memory.get(AQUARIUM_STORAGE_KEY);
    expect(savedRaw).toBeDefined();

    resetSharedAquariumForTest();
    attachAquariumStorage(port);
    const reloaded = acquireSharedAquariumWorld(Symbol('reloaded'), 600, 100, DEFAULT_AQUARIUM_SETTINGS);
    expect(reloaded.creatures[0].hunger).toBeCloseTo(88, 1);
    expect(reloaded.pellets).toHaveLength(2);
    expect(reloaded.plants).toHaveLength(PLANT_COUNT);

    // Direct serialize/restore round-trip sanity check + legacy fewer-plant snapshot upgrade.
    const serialized = serializeAquariumSnapshot(reloaded);
    const legacySnapshot = {
      ...serialized,
      plants: serialized.plants.slice(0, 6),
    };
    const targetWorld = createAquariumWorld(500, 100, DEFAULT_AQUARIUM_SETTINGS, deterministicRng());
    expect(restoreAquariumSnapshot(targetWorld, legacySnapshot, DEFAULT_AQUARIUM_SETTINGS)).toBe(true);
    expect(targetWorld.creatures[0].hunger).toBeCloseTo(88, 1);
    expect(targetWorld.plants).toHaveLength(PLANT_COUNT);
    expect(targetWorld.motes.length).toBeGreaterThan(0);
    resetSharedAquariumForTest();
  });

  test('bounds pellet count and clamps sprinkled pellets inside water bounds', () => {
    const world = createAquariumWorld(500, 100, DEFAULT_AQUARIUM_SETTINGS, deterministicRng());
    for (let i = 0; i < 30; i++) {
      dropPellet(world, i * 15, 25, 3);
    }
    expect(world.pellets.length).toBeLessThanOrEqual(MAX_PELLETS);

    world.pellets.length = 0;
    sprinklePellets(world, 6);
    expect(world.pellets).toHaveLength(6);
    const top = waterSurfaceY(100);
    const floor = seabedY(100);
    for (const pellet of world.pellets) {
      expect(pellet.y).toBeGreaterThanOrEqual(top);
      expect(pellet.y).toBeLessThanOrEqual(floor);
    }
  });

  test('fish can swim all the way to the far-left and far-right edges of the tank', () => {
    const settings = {
      ...DEFAULT_AQUARIUM_SETTINGS,
      fishCount: 1,
      crabCount: 0,
      jellyfishCount: 0,
      seahorseCount: 0,
      hungerRate: 0.2,
    };
    const world = createAquariumWorld(500, 110, settings, deterministicRng());
    const fish = world.creatures[0];
    fish.state = 'roaming';
    fish.hunger = 10;

    fish.targetX = 0;
    fish.stateTimer = 20;
    for (let i = 0; i < 400 && fish.x > 4; i++) {
      stepAquariumWorld(world, 0.05, settings);
    }
    expect(fish.x).toBeLessThanOrEqual(4);

    fish.state = 'roaming';
    fish.targetX = 500;
    fish.stateTimer = 25;
    for (let i = 0; i < 450 && fish.x < 496; i++) {
      stepAquariumWorld(world, 0.05, settings);
    }
    expect(fish.x).toBeGreaterThanOrEqual(496);
  });
});

describe('aquarium crew world contribution', () => {
  test('registers an ambient aquarium crewWorld skin with backdrop renderer', async () => {
    const { crewWorldExtensionPoint } = await import('@dirijen/web-sdk/client');
    const { activate } = await import('../src/client.tsx');
    const noop = (): void => {};
    const dispose = activate({
      storage: {
        getSync: () => undefined,
        set: () => {},
      },
      ui: {
        registerSlotItem: () => noop,
      },
      commands: {
        register: () => noop,
      },
      actions: {
        contribute: () => noop,
      },
      extensions: {
        contribute: (point: string | { id: string }, input: unknown) => {
          if (typeof point === 'string' && point === 'coordination.crewWorld') {
            return crewWorldExtensionPoint.contribute({
              ...(input as Omit<
                Parameters<typeof crewWorldExtensionPoint.contribute>[0],
                'pluginId'
              >),
              pluginId: 'aquarium',
            });
          }
          return noop;
        },
      },
    } as unknown as Parameters<typeof activate>[0]);
    try {
      const entry = crewWorldExtensionPoint.resolved().find((item) => item.id === 'aquarium');
      expect(entry).toBeDefined();
      expect(entry?.spec.ambient).toBe(true);
      expect(entry?.spec.layoutPreset).toBe('orbit');
      expect(entry?.spec.className).toBe('crew-world-aquarium');
      expect(typeof entry?.spec.renderBackdrop).toBe('function');
    } finally {
      dispose();
    }
  });
});

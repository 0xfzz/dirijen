import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { validatePluginManifest } from '@dirijen/web-sdk';
import { createClientRuntime, createMemoryStorage } from '@dirijen/web-sdk/client';
import { ClientRuntimeProvider, PluginProvider } from '@dirijen/web-sdk/client/plugins/react';
import { lintPluginUi } from '@dirijen/web-sdk/dev';
import { AquariumBackdrop } from '../src/aquarium-backdrop.tsx';
import { AquariumStoreProvider } from '../src/aquarium-context.ts';
import {
  createAquariumStore,
  type AquariumStore,
} from '../src/aquarium-store.ts';
import { resolveAquariumPalette } from '../src/canvas-renderer.ts';
import {
  AQUARIUM_SETTINGS_SPEC,
  AQUARIUM_STORAGE_KEY,
  type AquariumStoragePort,
  DEFAULT_AQUARIUM_SETTINGS,
  readComposerBackdropContext,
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

function symbolSessionB(): symbol {
  return Symbol('session-b');
}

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

  test('manifest schema matches typed settings spec and slot context decodes safely', () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8')) as {
      settingsSchema: { properties: Record<string, Record<string, unknown>> };
    };
    expect(Object.keys(manifest.settingsSchema.properties).sort()).toEqual(
      Object.keys(AQUARIUM_SETTINGS_SPEC).sort(),
    );
    for (const [key, spec] of Object.entries(AQUARIUM_SETTINGS_SPEC)) {
      const property = manifest.settingsSchema.properties[key];
      expect(property?.['type']).toBe(spec.type);
      expect(property?.['default']).toBe(spec.default);
      if (spec.type === 'number') {
        expect(property?.['minimum']).toBe(spec.minimum);
        expect(property?.['maximum']).toBe(spec.maximum);
      }
    }
    expect(readComposerBackdropContext({ sessionId: 'ses_1', busy: true })).toEqual({
      sessionId: 'ses_1',
      busy: true,
    });
    expect(readComposerBackdropContext({ session: { id: 'ses_2' } })).toEqual({
      session: { id: 'ses_2' },
    });
    expect(readComposerBackdropContext({ sessionId: 42, session: { id: 7 } })).toEqual({});
    expect(readComposerBackdropContext(null)).toEqual({});
  });

  test('restore uses resolved settings instead of literal defaults', () => {
    const custom = resolveAquariumSettings({
      fishCount: 2,
      crabCount: 1,
      jellyfishCount: 4,
      seahorseCount: 0,
    });
    const world = createAquariumWorld(500, 100, custom, deterministicRng());
    const saved = serializeAquariumSnapshot(world, 1_000);
    const restored = createAquariumWorld(500, 100, DEFAULT_AQUARIUM_SETTINGS, deterministicRng());
    expect(restoreAquariumSnapshot(restored, saved, custom)).toBe(true);
    expect(restored.creatures.filter((c) => c.species === 'fish')).toHaveLength(2);
    expect(restored.creatures.filter((c) => c.species === 'seahorse')).toHaveLength(0);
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
    if (!fish || !crab || !jelly || !seahorse) {
      throw new Error('expected one creature of each species');
    }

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

  test('scopes world state per store instance and persists snapshots through an injected clock', () => {
    let now = 1_000;
    const store: AquariumStore = createAquariumStore({ now: () => now });
    const memory = new Map<string, unknown>();
    const port: AquariumStoragePort = {
      getSync: <T = unknown>(key: string) => memory.get(key) as T | undefined,
      set: (key, value) => {
        memory.set(key, value);
      },
    };
    store.attachStorage(port, DEFAULT_AQUARIUM_SETTINGS);

    const sessionA = Symbol('session-a');
    const worldA = store.acquireWorld(sessionA, 720, 110, DEFAULT_AQUARIUM_SETTINGS);
    const firstA = worldA.creatures[0];
    if (!firstA) throw new Error('expected at least one creature');
    firstA.hunger = 88;
    store.dropPellet(360, 40, 720, 110, 2);
    const firstFishId = firstA.id;
    const plantIds = worldA.plants.map((p) => p.id);

    // Switching from session A to session B keeps the exact same living world and pellets.
    store.releaseViewport(sessionA);
    const sessionB = symbolSessionB();
    const worldB = store.acquireWorld(sessionB, 720, 110, DEFAULT_AQUARIUM_SETTINGS);
    const firstB = worldB.creatures[0];
    if (!firstB) throw new Error('expected at least one creature');

    expect(worldB).toBe(worldA);
    expect(firstB.id).toBe(firstFishId);
    expect(firstB.hunger).toBeCloseTo(88, 2);
    expect(worldB.pellets).toHaveLength(2);
    expect(worldB.plants.map((p) => p.id)).toEqual(plantIds);

    // Flushing & restoring onto a fresh store (e.g. page reload) preserves hunger, flora, and pellets.
    now = 2_500;
    store.flush();
    const savedRaw = memory.get(AQUARIUM_STORAGE_KEY) as { savedAt?: number } | undefined;
    expect(savedRaw).toBeDefined();
    expect(savedRaw?.savedAt).toBe(2_500);

    store.dispose();
    expect(store.getWorld()).toBeNull();
    const reloadedStore = createAquariumStore({ now: () => now });
    reloadedStore.attachStorage(port, DEFAULT_AQUARIUM_SETTINGS);
    const reloaded = reloadedStore.acquireWorld(
      Symbol('reloaded'),
      600,
      100,
      DEFAULT_AQUARIUM_SETTINGS,
    );
    expect(reloaded.creatures[0]?.hunger).toBeCloseTo(88, 1);
    expect(reloaded.pellets).toHaveLength(2);
    expect(reloaded.plants).toHaveLength(PLANT_COUNT);

    // Direct serialize/restore round-trip sanity check + legacy fewer-plant snapshot upgrade.
    const serialized = serializeAquariumSnapshot(reloaded, 3_000);
    expect(serialized.savedAt).toBe(3_000);
    const legacySnapshot = {
      ...serialized,
      plants: serialized.plants.slice(0, 6),
    };
    const targetWorld = createAquariumWorld(500, 100, DEFAULT_AQUARIUM_SETTINGS, deterministicRng());
    expect(restoreAquariumSnapshot(targetWorld, legacySnapshot, DEFAULT_AQUARIUM_SETTINGS)).toBe(true);
    expect(targetWorld.creatures[0]?.hunger).toBeCloseTo(88, 1);
    expect(targetWorld.plants).toHaveLength(PLANT_COUNT);
    expect(targetWorld.motes.length).toBeGreaterThan(0);
    reloadedStore.dispose();
  });

  test('two aquarium store instances are isolated and dispose clears listeners', () => {
    const storeA = createAquariumStore({ now: () => 10 });
    const storeB = createAquariumStore({ now: () => 20 });
    const worldA = storeA.acquireWorld(Symbol('a'), 500, 100, DEFAULT_AQUARIUM_SETTINGS);
    const worldB = storeB.acquireWorld(Symbol('b'), 500, 100, DEFAULT_AQUARIUM_SETTINGS);
    expect(worldA).not.toBe(worldB);

    const seenA: Array<string | undefined> = [];
    const seenB: Array<string | undefined> = [];
    storeA.subscribeFeed((sessionId) => seenA.push(sessionId));
    storeB.subscribeFeed((sessionId) => seenB.push(sessionId));

    storeA.triggerFeed('session-a');
    storeB.triggerFeed('session-b');
    expect(seenA).toEqual(['session-a']);
    expect(seenB).toEqual(['session-b']);

    storeA.dispose();
    storeA.triggerFeed('after-dispose');
    expect(seenA).toEqual(['session-a']);
    expect(storeA.getWorld()).toBeNull();
    expect(storeB.getWorld()).toBe(worldB);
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
    if (!fish) throw new Error('expected a fish');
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

  test('aquarium CSS uses semantic theme tokens and honors host animations-off', () => {
    const css = readFileSync(join(PLUGIN_ROOT, 'src', 'styles.css'), 'utf8');
    const declarations = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(declarations).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(declarations).toContain('var(--info)');
    expect(declarations).toContain('var(--brand)');
    expect(declarations).toContain('var(--positive)');
    expect(declarations).toContain('html[data-animations="off"]');
  });

  test('aquarium palette resolves semantic tokens from computed theme style', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
    const tokens: Record<string, string> = {
      '--background': 'rgb(255, 255, 255)',
      '--info': 'rgb(29, 78, 216)',
      '--brand': 'rgb(37, 99, 235)',
      '--positive': 'rgb(17, 107, 51)',
      '--warning': 'rgb(138, 80, 6)',
      '--muted-foreground': 'rgb(95, 95, 90)',
      '--code-attribute': 'rgb(180, 83, 9)',
      '--code-tag': 'rgb(190, 24, 93)',
      '--code-keyword': 'rgb(109, 40, 217)',
      '--code-string': 'rgb(21, 128, 61)',
      '--code-type': 'rgb(14, 116, 144)',
    };
    const style = {
      color: 'rgb(24, 24, 27)',
      borderColor: 'rgb(228, 228, 231)',
      getPropertyValue: (name: string) => tokens[name] ?? '',
    };
    Object.defineProperty(globalThis, 'getComputedStyle', {
      configurable: true,
      writable: true,
      value: () => style,
    });
    try {
      const palette = resolveAquariumPalette({} as HTMLElement);
      expect(palette.waterTop).toBe('rgb(29, 78, 216)');
      expect(palette.waterDeep).toBe('rgb(37, 99, 235)');
      expect(palette.sand).toBe('rgb(95, 95, 90)');
      expect(palette.plantColors).toContain('rgb(21, 128, 61)');
    } finally {
      if (previous === undefined) Reflect.deleteProperty(globalThis, 'getComputedStyle');
      else Object.defineProperty(globalThis, 'getComputedStyle', previous);
    }
  });

  test('aquarium canvas loop follows the host motion setting reactively', async () => {
    const keys = [
      'window',
      'document',
      'Node',
      'Element',
      'HTMLElement',
      'HTMLCanvasElement',
      'MutationObserver',
      'ResizeObserver',
      'IntersectionObserver',
      'getComputedStyle',
      'IS_REACT_ACT_ENVIRONMENT',
    ] as const;
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const key of keys) previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const win = new Window({ url: 'http://example.com/' });
    let rafCalls = 0;
    Object.defineProperty(win, 'requestAnimationFrame', {
      configurable: true,
      writable: true,
      value: () => {
        rafCalls += 1;
        return rafCalls;
      },
    });
    win.cancelAnimationFrame = () => {};
    const gradient = { addColorStop: () => {} };
    const fakeCtx = new Proxy<Record<PropertyKey, unknown>>(
      {},
      {
        get(target, prop) {
          if (prop === 'createLinearGradient') return () => gradient;
          if (prop in target) return target[prop];
          return () => {};
        },
        set(target, prop, value) {
          target[prop] = value;
          return true;
        },
      },
    );
    win.HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as never;
    Object.assign(globalThis, {
      window: win,
      document: win.document,
      Node: win.Node,
      Element: win.Element,
      HTMLElement: win.HTMLElement,
      HTMLCanvasElement: win.HTMLCanvasElement,
      MutationObserver: win.MutationObserver,
      ResizeObserver: undefined,
      IntersectionObserver: undefined,
      getComputedStyle: win.getComputedStyle.bind(win),
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const runtime = createClientRuntime({ storage: createMemoryStorage() });
    const store = createAquariumStore({ now: () => 0, rng: () => 0.5 });
    const sdk = {
      settings: {
        subscribe: () => () => {},
        getSnapshot: () => 0,
        get: () => ({}),
      },
    };
    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 0));
      });
    };
    try {
      act(() => {
        root.render(
          createElement(
            ClientRuntimeProvider,
            { runtime },
            createElement(
              PluginProvider,
              { sdk: sdk as never },
              createElement(
                AquariumStoreProvider,
                { value: store },
                createElement(AquariumBackdrop, { context: {} }),
              ),
            ),
          ),
        );
      });
      expect(rafCalls).toBe(1);
      act(() => {
        win.document.documentElement.setAttribute('data-animations', 'off');
      });
      await settle();
      expect(rafCalls).toBe(1);
      act(() => {
        win.document.documentElement.removeAttribute('data-animations');
      });
      await settle();
      expect(rafCalls).toBe(2);
    } finally {
      act(() => root.unmount());
      store.dispose();
      runtime.dispose();
      for (const key of keys) {
        const descriptor = previous.get(key);
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, descriptor);
      }
    }
  });
});

describe('aquarium crew world contribution', () => {
  test('registers an ambient aquarium crewWorld skin with backdrop renderer', async () => {
    const { crewWorldExtensionPoint } = await import('@dirijen/web-sdk/client');
    const { activate } = await import('../src/client.tsx');
    const noop = (): void => {};
    const dispose = activate({
      settings: { get: () => ({}) },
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

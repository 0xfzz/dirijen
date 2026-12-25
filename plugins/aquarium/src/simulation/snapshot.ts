import { clamp } from '@dirijen/web-sdk';
import type { AquariumSettings } from '../shared.ts';
import { HUNGRY_THRESHOLD, MAX_PELLETS, PLANT_COUNT } from './constants.ts';
import { horizontalBoundsFor, randRange, seabedY, waterSurfaceY } from './geometry.ts';
import { syncAquariumPopulation } from './population.ts';
import { createSinglePlant } from './spawning.ts';
import type {
  AquariumWorld,
  AquariumWorldSnapshot,
  Creature,
  CreatureSpecies,
  CreatureState,
  PlantKind,
  SeaPlant,
} from './types.ts';

export function serializeAquariumSnapshot(world: AquariumWorld, savedAt = 0): AquariumWorldSnapshot {
  const w = Math.max(1, world.width);
  const h = Math.max(1, world.height);
  return {
    version: 1,
    savedAt,
    creatures: world.creatures.map((c) => ({
      species: c.species,
      variant: c.variant,
      xNorm: clamp(c.x / w, 0, 1),
      yNorm: clamp(c.y / h, 0.1, 0.95),
      facing: c.facing,
      size: c.size,
      hunger: Number(c.hunger.toFixed(2)),
      state: c.state === 'foraging' ? (c.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming') : c.state,
    })),
    plants: world.plants,
    pellets: world.pellets
      .filter((p) => !p.eaten)
      .slice(0, MAX_PELLETS)
      .map((p) => ({
        xNorm: clamp(p.x / w, 0.005, 0.995),
        yNorm: clamp(p.y / h, 0.1, 0.98),
        settled: p.settled,
        age: Number(p.age.toFixed(2)),
      })),
  };
}

function isValidSpecies(value: unknown): value is CreatureSpecies {
  return value === 'fish' || value === 'crab' || value === 'jellyfish' || value === 'seahorse';
}

function isValidState(value: unknown): value is CreatureState {
  return (
    value === 'roaming' ||
    value === 'hungry' ||
    value === 'foraging' ||
    value === 'eating' ||
    value === 'resting'
  );
}

function isValidPlantKind(value: unknown): value is PlantKind {
  return (
    value === 'kelp' ||
    value === 'seagrass' ||
    value === 'coral' ||
    value === 'anemone' ||
    value === 'fan' ||
    value === 'mossrock'
  );
}

export function restoreAquariumSnapshot(
  world: AquariumWorld,
  raw: unknown,
  settings: AquariumSettings,
): boolean {
  if (typeof raw !== 'object' || raw === null) return false;
  const snap = raw as Partial<AquariumWorldSnapshot>;
  if (snap.version !== 1 || !Array.isArray(snap.creatures)) return false;

  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);
  const minY = top + 14;
  const maxY = Math.max(minY + 10, floor - 16);

  const restoredCreatures: Creature[] = [];
  for (const item of snap.creatures) {
    if (typeof item !== 'object' || item === null || !isValidSpecies(item.species)) continue;
    const size =
      typeof item.size === 'number' && Number.isFinite(item.size) ? clamp(item.size, 0.8, 1.6) : 1.15;
    const xNorm =
      typeof item.xNorm === 'number' && Number.isFinite(item.xNorm) ? clamp(item.xNorm, 0, 1) : 0.5;
    const yNorm =
      typeof item.yNorm === 'number' && Number.isFinite(item.yNorm) ? clamp(item.yNorm, 0.15, 0.92) : 0.5;
    const hunger =
      typeof item.hunger === 'number' && Number.isFinite(item.hunger) ? clamp(item.hunger, 0, 100) : 30;
    const facing: 1 | -1 = item.facing === -1 ? -1 : 1;
    const y = item.species === 'crab' ? floor - 5 * size : clamp(yNorm * world.height, minY, maxY);
    const { minX, maxX } = horizontalBoundsFor(item.species, world.width);

    const creature: Creature = {
      id: world.nextId++,
      species: item.species,
      variant:
        typeof item.variant === 'number' && Number.isFinite(item.variant)
          ? Math.abs(Math.round(item.variant)) % 4
          : 0,
      x: clamp(xNorm * world.width, minX, maxX),
      y,
      vx: facing * (item.species === 'jellyfish' ? 7 : 18),
      vy: 0,
      facing,
      size,
      hunger,
      state: isValidState(item.state) ? item.state : hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming',
      stateTimer: randRange(world.rng, 1.0, 3.0),
      targetX: randRange(world.rng, minX, maxX),
      targetY: item.species === 'crab' ? y : randRange(world.rng, minY, maxY),
      targetPelletId: null,
      phase: randRange(world.rng, 0, Math.PI * 2),
      pulseTimer: randRange(world.rng, 0.2, 1.3),
      pulseEnergy: 0,
    };
    restoredCreatures.push(creature);
  }

  if (restoredCreatures.length > 0) {
    world.creatures = restoredCreatures;
  }

  if (Array.isArray(snap.plants) && snap.plants.length > 0) {
    const validPlants: SeaPlant[] = [];
    for (const p of snap.plants) {
      if (typeof p !== 'object' || p === null || !isValidPlantKind(p.kind)) continue;
      validPlants.push({
        id: world.nextId++,
        kind: p.kind,
        xNorm: clamp(typeof p.xNorm === 'number' ? p.xNorm : 0.5, 0.01, 0.99),
        heightRatio: clamp(typeof p.heightRatio === 'number' ? p.heightRatio : 0.45, 0.14, 0.88),
        strands: clamp(Math.round(typeof p.strands === 'number' ? p.strands : 2), 1, 9),
        variant: typeof p.variant === 'number' ? Math.abs(Math.round(p.variant)) % 4 : 0,
        phaseOffset: typeof p.phaseOffset === 'number' ? p.phaseOffset : 0,
        layer: p.layer === 1 ? 1 : 0,
      });
    }
    if (validPlants.length > 0) {
      // Smoothly enrich upgraded snapshots that stored fewer plants so the reef feels lush.
      for (let i = validPlants.length; i < PLANT_COUNT; i++) {
        validPlants.push(createSinglePlant(world, i, PLANT_COUNT));
      }
      world.plants = validPlants;
    }
  }

  if (Array.isArray(snap.pellets)) {
    world.pellets = [];
    for (const p of snap.pellets.slice(0, MAX_PELLETS)) {
      if (typeof p !== 'object' || p === null) continue;
      const age = typeof p.age === 'number' && Number.isFinite(p.age) ? clamp(p.age, 0, 17) : 0;
      const settled = Boolean(p.settled);
      world.pellets.push({
        id: world.nextId++,
        x: clamp(
          (typeof p.xNorm === 'number' ? p.xNorm : 0.5) * world.width,
          2,
          Math.max(4, world.width - 2),
        ),
        y: settled
          ? floor - 2
          : clamp((typeof p.yNorm === 'number' ? p.yNorm : 0.3) * world.height, top + 1, floor - 2),
        vy: settled ? 0 : randRange(world.rng, 20, 31),
        age,
        maxAge: 18,
        eaten: false,
        settled,
        wobblePhase: randRange(world.rng, 0, Math.PI * 2),
      });
    }
  }

  syncAquariumPopulation(world, settings);
  return true;
}

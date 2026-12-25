import { clamp } from '@dirijen/web-sdk';
import { PLANT_COUNT } from './constants.ts';
import { horizontalBoundsFor, randRange, seabedY, waterSurfaceY } from './geometry.ts';
import type {
  AquariumWorld,
  Bubble,
  Creature,
  CreatureSpecies,
  PlantKind,
  SeaPlant,
  WaterMote,
} from './types.ts';

export function spawnBubble(world: AquariumWorld, x?: number, y?: number, radius?: number): Bubble {
  const top = waterSurfaceY(world.height);
  const bottom = seabedY(world.height);
  let startX = x;
  if (startX === undefined && world.plants.length > 0 && world.rng() < 0.45) {
    const anchor = world.plants[Math.floor(world.rng() * world.plants.length)];
    if (anchor !== undefined) {
      startX = clamp(
        anchor.xNorm * world.width + randRange(world.rng, -6, 6),
        4,
        Math.max(8, world.width - 4),
      );
    }
  }
  return {
    x: startX ?? randRange(world.rng, 4, Math.max(8, world.width - 4)),
    y: y ?? randRange(world.rng, top + 6, Math.max(top + 12, bottom - 4)),
    vy: randRange(world.rng, 11, 22),
    radius: radius ?? randRange(world.rng, 1.3, 3.1),
    alpha: randRange(world.rng, 0.24, 0.56),
    wobblePhase: randRange(world.rng, 0, Math.PI * 2),
  };
}

export function spawnMote(world: AquariumWorld): WaterMote {
  const top = waterSurfaceY(world.height);
  const bottom = seabedY(world.height);
  return {
    x: randRange(world.rng, 2, Math.max(6, world.width - 2)),
    y: randRange(world.rng, top + 6, Math.max(top + 12, bottom - 6)),
    vx: randRange(world.rng, 3.5, 9.5) * (world.rng() < 0.5 ? 1 : -1),
    vy: randRange(world.rng, -2.5, 2.5),
    radius: randRange(world.rng, 0.8, 1.8),
    alpha: randRange(world.rng, 0.14, 0.34),
    phase: randRange(world.rng, 0, Math.PI * 2),
  };
}

const PLANT_SEQUENCE: readonly PlantKind[] = [
  'kelp',
  'seagrass',
  'coral',
  'anemone',
  'seagrass',
  'fan',
  'mossrock',
  'kelp',
  'seagrass',
  'coral',
];

export function createSinglePlant(world: AquariumWorld, slotIndex: number, count: number): SeaPlant {
  const slotCenter = (slotIndex + 0.5) / count;
  const xNorm = clamp(slotCenter + randRange(world.rng, -0.022, 0.022), 0.01, 0.99);
  const kind = PLANT_SEQUENCE[slotIndex % PLANT_SEQUENCE.length] ?? 'seagrass';
  const layer: 0 | 1 = kind === 'kelp' || kind === 'fan' || slotIndex % 3 === 0 ? 0 : 1;

  const heightRatioByKind: Record<PlantKind, [number, number]> = {
    kelp: [0.58, 0.86],
    seagrass: layer === 0 ? [0.42, 0.64] : [0.24, 0.42],
    coral: [0.28, 0.48],
    anemone: [0.22, 0.36],
    fan: [0.44, 0.72],
    mossrock: [0.16, 0.28],
  };
  const strandsByKind: Record<PlantKind, [number, number]> = {
    kelp: [1, 3],
    seagrass: [4, 8],
    coral: [2, 4],
    anemone: [5, 9],
    fan: [2, 4],
    mossrock: [3, 6],
  };

  const [minH, maxH] = heightRatioByKind[kind];
  const [minS, maxS] = strandsByKind[kind];

  return {
    id: world.nextId++,
    kind,
    xNorm,
    heightRatio: randRange(world.rng, minH, maxH),
    strands: Math.floor(randRange(world.rng, minS, maxS)),
    variant: slotIndex % 4,
    phaseOffset: randRange(world.rng, 0, Math.PI * 2),
    layer,
  };
}

export function createSeaPlants(world: AquariumWorld, count = PLANT_COUNT): SeaPlant[] {
  const plants: SeaPlant[] = [];
  for (let i = 0; i < count; i++) {
    plants.push(createSinglePlant(world, i, count));
  }
  return plants;
}

export function createCreature(world: AquariumWorld, species: CreatureSpecies): Creature {
  const id = world.nextId++;
  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);
  const { minX, maxX } = horizontalBoundsFor(species, world.width);
  // Larger, bolder sizes so fish, crabs, jellyfish, and seahorses read clearly behind the composer.
  const size =
    species === 'fish'
      ? randRange(world.rng, 1.0, 1.38)
      : species === 'crab'
        ? randRange(world.rng, 1.05, 1.32)
        : species === 'seahorse'
          ? randRange(world.rng, 1.0, 1.24)
          : randRange(world.rng, 1.0, 1.34);

  const yMin = top + 14;
  const yMax = Math.max(yMin + 10, floor - 16);
  const x = randRange(world.rng, minX, maxX);
  const y = species === 'crab' ? floor - 5 * size : randRange(world.rng, yMin, yMax);
  const facing: 1 | -1 = world.rng() < 0.5 ? 1 : -1;

  return {
    id,
    species,
    variant: id % 4,
    x,
    y,
    vx: facing * (species === 'jellyfish' ? 7 : species === 'seahorse' ? 9 : 20),
    vy: 0,
    facing,
    size,
    hunger: randRange(world.rng, 15, 52),
    state: 'roaming',
    stateTimer: randRange(world.rng, 1.2, 3.8),
    targetX: randRange(world.rng, minX, maxX),
    targetY: species === 'crab' ? floor - 5 * size : randRange(world.rng, yMin, yMax),
    targetPelletId: null,
    phase: randRange(world.rng, 0, Math.PI * 2),
    pulseTimer: randRange(world.rng, 0.2, 1.4),
    pulseEnergy: 0,
  };
}

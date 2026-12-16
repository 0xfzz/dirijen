import type { AquariumSettings } from './shared.ts';

export type CreatureSpecies = 'fish' | 'crab' | 'jellyfish' | 'seahorse';
export type CreatureState = 'roaming' | 'hungry' | 'foraging' | 'eating' | 'resting';
export type PlantKind = 'kelp' | 'seagrass' | 'coral' | 'anemone' | 'fan' | 'mossrock';

export interface Creature {
  readonly id: number;
  readonly species: CreatureSpecies;
  readonly variant: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  size: number;
  hunger: number;
  state: CreatureState;
  stateTimer: number;
  targetX: number;
  targetY: number;
  targetPelletId: number | null;
  phase: number;
  pulseTimer: number;
  pulseEnergy: number;
}

export interface SeaPlant {
  readonly id: number;
  readonly kind: PlantKind;
  readonly xNorm: number;
  readonly heightRatio: number;
  readonly strands: number;
  readonly variant: number;
  readonly phaseOffset: number;
  readonly layer?: 0 | 1;
}

export interface Pellet {
  id: number;
  x: number;
  y: number;
  vy: number;
  age: number;
  maxAge: number;
  eaten: boolean;
  settled: boolean;
  wobblePhase: number;
}

export interface Bubble {
  x: number;
  y: number;
  vy: number;
  radius: number;
  alpha: number;
  wobblePhase: number;
}

export interface Ripple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
}

export interface WaterMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
}

export interface AquariumWorld {
  width: number;
  height: number;
  time: number;
  nextId: number;
  creatures: Creature[];
  plants: SeaPlant[];
  pellets: Pellet[];
  bubbles: Bubble[];
  ripples: Ripple[];
  motes: WaterMote[];
  rng: () => number;
}

export interface AquariumSnapshotCreature {
  readonly species: CreatureSpecies;
  readonly variant: number;
  readonly xNorm: number;
  readonly yNorm: number;
  readonly facing: 1 | -1;
  readonly size: number;
  readonly hunger: number;
  readonly state: CreatureState;
}

export interface AquariumSnapshotPellet {
  readonly xNorm: number;
  readonly yNorm: number;
  readonly settled: boolean;
  readonly age: number;
}

export interface AquariumWorldSnapshot {
  readonly version: 1;
  readonly savedAt: number;
  readonly creatures: readonly AquariumSnapshotCreature[];
  readonly plants: readonly SeaPlant[];
  readonly pellets: readonly AquariumSnapshotPellet[];
}

export const HUNGRY_THRESHOLD = 55;
export const MILD_FORAGE_THRESHOLD = 22;
export const PELLET_NUTRITION = 42;
export const MAX_PELLETS = 48;
export const MAX_RIPPLES = 16;
export const BUBBLE_POOL_SIZE = 20;
export const MOTE_POOL_SIZE = 18;
export const PLANT_COUNT = 28;

function horizontalBoundsFor(species: CreatureSpecies, width: number): { minX: number; maxX: number } {
  const safeWidth = Math.max(24, width);
  const margin = species === 'crab' ? 4 : species === 'jellyfish' || species === 'seahorse' ? 2 : 0;
  return { minX: margin, maxX: Math.max(margin + 4, safeWidth - margin) };
}

export function waterSurfaceY(height: number): number {
  if (height <= 0) return 0;
  return Math.min(20, Math.max(8, height * 0.14));
}

export function seabedY(height: number): number {
  const top = waterSurfaceY(height);
  return Math.max(top + 24, height - 6);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function randRange(rng: () => number, min: number, max: number): number {
  return min + (max - min) * rng();
}

function spawnBubble(world: AquariumWorld, x?: number, y?: number, radius?: number): Bubble {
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

function spawnMote(world: AquariumWorld): WaterMote {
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

function createSinglePlant(world: AquariumWorld, slotIndex: number, count: number): SeaPlant {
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

function createSeaPlants(world: AquariumWorld, count = PLANT_COUNT): SeaPlant[] {
  const plants: SeaPlant[] = [];
  for (let i = 0; i < count; i++) {
    plants.push(createSinglePlant(world, i, count));
  }
  return plants;
}

function createCreature(world: AquariumWorld, species: CreatureSpecies): Creature {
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

export function createAquariumWorld(
  width: number,
  height: number,
  settings: AquariumSettings,
  rng: () => number = Math.random,
): AquariumWorld {
  const safeW = Math.max(80, width);
  const safeH = Math.max(60, height);
  const world: AquariumWorld = {
    width: safeW,
    height: safeH,
    time: 0,
    nextId: 1,
    creatures: [],
    plants: [],
    pellets: [],
    bubbles: [],
    ripples: [],
    motes: [],
    rng,
  };

  world.plants = createSeaPlants(world, PLANT_COUNT);
  for (let i = 0; i < BUBBLE_POOL_SIZE; i++) {
    world.bubbles.push(spawnBubble(world));
  }
  for (let i = 0; i < MOTE_POOL_SIZE; i++) {
    world.motes.push(spawnMote(world));
  }

  syncAquariumPopulation(world, settings);
  return world;
}

export function serializeAquariumSnapshot(world: AquariumWorld): AquariumWorldSnapshot {
  const w = Math.max(1, world.width);
  const h = Math.max(1, world.height);
  return {
    version: 1,
    savedAt: Date.now(),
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

function reconcileSpeciesCount(world: AquariumWorld, species: CreatureSpecies, targetCount: number): void {
  const existingIndices: number[] = [];
  for (let i = 0; i < world.creatures.length; i++) {
    const creature = world.creatures[i];
    if (creature !== undefined && creature.species === species) {
      existingIndices.push(i);
    }
  }

  const delta = targetCount - existingIndices.length;
  if (delta > 0) {
    for (let i = 0; i < delta; i++) {
      world.creatures.push(createCreature(world, species));
    }
  } else if (delta < 0) {
    let toRemove = -delta;
    for (let i = world.creatures.length - 1; i >= 0 && toRemove > 0; i--) {
      const creature = world.creatures[i];
      if (creature !== undefined && creature.species === species) {
        world.creatures.splice(i, 1);
        toRemove--;
      }
    }
  }
}

export function syncAquariumPopulation(world: AquariumWorld, settings: AquariumSettings): void {
  reconcileSpeciesCount(world, 'fish', settings.fishCount);
  reconcileSpeciesCount(world, 'crab', settings.crabCount);
  reconcileSpeciesCount(world, 'jellyfish', settings.jellyfishCount);
  reconcileSpeciesCount(world, 'seahorse', settings.seahorseCount);
}

export function resizeAquariumWorld(world: AquariumWorld, width: number, height: number): void {
  const safeW = Math.max(80, width);
  const safeH = Math.max(60, height);
  if (world.width === safeW && world.height === safeH) return;

  const prevW = Math.max(1, world.width);
  world.width = safeW;
  world.height = safeH;
  const top = waterSurfaceY(safeH);
  const floor = seabedY(safeH);

  // Proportionally scale X across resizes so creatures stay balanced across the dock width.
  const ratioX = safeW / prevW;
  for (const c of world.creatures) {
    const { minX, maxX } = horizontalBoundsFor(c.species, safeW);
    c.x = clamp(c.x * ratioX, minX, maxX);
    c.targetX = clamp(c.targetX * ratioX, minX, maxX);
    if (c.species === 'crab') {
      c.y = floor - 5 * c.size;
      c.targetY = c.y;
    } else {
      c.y = clamp(c.y, top + 14, Math.max(top + 18, floor - 16));
      c.targetY = clamp(c.targetY, top + 14, Math.max(top + 18, floor - 16));
    }
  }

  for (const pellet of world.pellets) {
    pellet.x = clamp(pellet.x * ratioX, 2, safeW - 2);
    pellet.y = clamp(pellet.y, top, floor - 2);
  }

  for (const mote of world.motes) {
    mote.x = clamp(mote.x * ratioX, 2, safeW - 2);
    mote.y = clamp(mote.y, top + 4, Math.max(top + 8, floor - 4));
  }
}

function addRipple(world: AquariumWorld, x: number, y: number, maxRadius: number): void {
  if (world.ripples.length >= MAX_RIPPLES) {
    world.ripples.shift();
  }
  world.ripples.push({
    x,
    y,
    radius: 3,
    maxRadius,
    alpha: 0.72,
  });
}

export function dropPellet(world: AquariumWorld, x: number, y: number, count = 2): void {
  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);
  const clampedX = clamp(x, 2, Math.max(4, world.width - 2));
  const clampedY = clamp(y, top + 1, Math.max(top + 4, floor - 4));

  for (let i = 0; i < count; i++) {
    if (world.pellets.length >= MAX_PELLETS) {
      world.pellets.shift();
    }
    const spreadX = count === 1 ? 0 : randRange(world.rng, -11, 11);
    const spreadY = count === 1 ? 0 : randRange(world.rng, -4, 4);
    world.pellets.push({
      id: world.nextId++,
      x: clamp(clampedX + spreadX, 2, Math.max(4, world.width - 2)),
      y: clamp(clampedY + spreadY, top + 1, Math.max(top + 3, floor - 3)),
      vy: randRange(world.rng, 20, 31),
      age: 0,
      maxAge: 18,
      eaten: false,
      settled: false,
      wobblePhase: randRange(world.rng, 0, Math.PI * 2),
    });
  }

  addRipple(world, clampedX, clampedY, randRange(world.rng, 18, 28));
}

export function sprinklePellets(world: AquariumWorld, count = 6): void {
  const top = waterSurfaceY(world.height);
  const span = Math.max(20, world.width - 16);
  for (let i = 0; i < count; i++) {
    const px = 8 + ((i + 0.5) / count) * span + randRange(world.rng, -8, 8);
    dropPellet(world, px, top + 2, 1);
  }
}

function findBestPelletFor(creature: Creature, world: AquariumWorld): Pellet | null {
  if (world.pellets.length === 0 || creature.hunger < MILD_FORAGE_THRESHOLD) return null;

  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);
  const depth = Math.max(20, floor - top);

  const eager = creature.hunger >= HUNGRY_THRESHOLD;
  const maxDistSq = eager ? Number.POSITIVE_INFINITY : 195 * 195;

  let best: Pellet | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const pellet of world.pellets) {
    if (pellet.eaten) continue;

    if (creature.species === 'crab' && !pellet.settled && pellet.y < top + depth * 0.42) {
      continue;
    }

    const dx = pellet.x - creature.x;
    const dy = pellet.y - creature.y;
    const distSq = dx * dx + dy * dy;
    if (distSq > maxDistSq) continue;

    const score = distSq + (creature.targetPelletId === pellet.id ? -180 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = pellet;
    }
  }

  return best;
}

function pickPlantAnchorX(world: AquariumWorld, fallbackMin: number, fallbackMax: number): number {
  if (world.plants.length === 0) return randRange(world.rng, fallbackMin, fallbackMax);
  const plant = world.plants[Math.floor(world.rng() * world.plants.length)];
  if (plant === undefined) return randRange(world.rng, fallbackMin, fallbackMax);
  return clamp(plant.xNorm * world.width + randRange(world.rng, -18, 18), fallbackMin, fallbackMax);
}

function pickWanderTarget(creature: Creature, world: AquariumWorld): void {
  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);
  const { minX, maxX } = horizontalBoundsFor(creature.species, world.width);

  const explorePlant =
    creature.species === 'seahorse' ? world.rng() < 0.65 : creature.species === 'fish' && world.rng() < 0.32;

  creature.targetX = explorePlant ? pickPlantAnchorX(world, minX, maxX) : randRange(world.rng, minX, maxX);

  if (creature.species === 'crab') {
    creature.targetY = floor - 5 * creature.size;
    creature.stateTimer = randRange(world.rng, 2.0, 4.6);
    return;
  }

  const minY = top + 14;
  const maxY = Math.max(minY + 10, floor - 16);
  if (creature.species === 'seahorse') {
    const lowCap = minY + (maxY - minY) * 0.25;
    creature.targetY = randRange(world.rng, lowCap, maxY);
    creature.stateTimer = randRange(world.rng, 2.8, 5.8);
    return;
  }

  const travelDuration = clamp(Math.abs(creature.targetX - creature.x) / 26, 2.2, 8.5);
  if (creature.hunger >= HUNGRY_THRESHOLD) {
    const upperCap = minY + (maxY - minY) * 0.6;
    creature.targetY = randRange(world.rng, minY, Math.max(minY + 4, upperCap));
    creature.stateTimer = Math.max(travelDuration, randRange(world.rng, 1.8, 3.2));
  } else {
    creature.targetY = randRange(world.rng, minY, maxY);
    creature.stateTimer = Math.max(travelDuration, randRange(world.rng, 2.5, 5.5));
  }
}

function consumePellet(creature: Creature, pellet: Pellet, world: AquariumWorld): void {
  pellet.eaten = true;
  creature.hunger = Math.max(0, creature.hunger - PELLET_NUTRITION);
  creature.targetPelletId = null;
  creature.state = 'eating';
  creature.stateTimer = creature.species === 'crab' ? 0.6 : 0.48;

  if (world.bubbles.length > 0) {
    const idx = Math.floor(world.rng() * world.bubbles.length);
    const bubble = world.bubbles[idx];
    if (bubble !== undefined) {
      bubble.x = creature.x;
      bubble.y = Math.max(waterSurfaceY(world.height) + 4, creature.y - 6);
      bubble.alpha = 0.65;
    }
  }
}

function computeFishSchoolNudge(creature: Creature, world: AquariumWorld): { nx: number; ny: number } {
  let sepX = 0;
  let sepY = 0;
  let cohX = 0;
  let cohY = 0;
  let neighbors = 0;

  for (const other of world.creatures) {
    if (other.id === creature.id || other.species !== 'fish') continue;
    const dx = other.x - creature.x;
    const dy = other.y - creature.y;
    const distSq = dx * dx + dy * dy;
    if (distSq <= 1 || distSq > 95 * 95) continue;

    const dist = Math.sqrt(distSq);
    if (dist < 22) {
      const push = (22 - dist) / 22;
      sepX -= (dx / dist) * push * 18;
      sepY -= (dy / dist) * push * 14;
    } else if (dist < 85) {
      cohX += other.vx * 0.16;
      cohY += (other.y - creature.y) * 0.22;
      neighbors++;
    }
  }

  if (neighbors === 0) return { nx: sepX, ny: sepY };
  return {
    nx: sepX + cohX / neighbors,
    ny: sepY + cohY / neighbors,
  };
}

function updateFish(
  creature: Creature,
  world: AquariumWorld,
  dt: number,
  speedScale: number,
  targetPellet: Pellet | null,
): void {
  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);
  const minY = top + 14;
  const maxY = Math.max(minY + 10, floor - 16);

  let desiredX = creature.targetX;
  let desiredY = creature.targetY;
  let speed = 34 * speedScale;

  if (creature.state === 'eating') {
    speed = 10 * speedScale;
    creature.vx *= Math.exp(-4.5 * dt);
    creature.vy *= Math.exp(-4.5 * dt);
  } else if (targetPellet !== null) {
    creature.state = 'foraging';
    creature.targetPelletId = targetPellet.id;
    desiredX = targetPellet.x;
    desiredY = targetPellet.y;
    const urgency = creature.hunger >= HUNGRY_THRESHOLD ? 1.85 : 1.35;
    speed = 42 * urgency * speedScale;

    const dx = desiredX - creature.x;
    const dy = desiredY - creature.y;
    const eatRadius = 15 * creature.size;
    if (dx * dx + dy * dy <= eatRadius * eatRadius) {
      consumePellet(creature, targetPellet, world);
      return;
    }
  } else {
    creature.targetPelletId = null;
    if (creature.state === 'foraging') {
      creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
      pickWanderTarget(creature, world);
    }

    if (creature.state === 'resting') {
      speed = 10 * speedScale;
      if (creature.hunger >= HUNGRY_THRESHOLD || creature.stateTimer <= 0) {
        creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
        pickWanderTarget(creature, world);
      }
    } else {
      creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
      if (creature.state === 'hungry') speed = 42 * speedScale;

      const dx = desiredX - creature.x;
      const dy = desiredY - creature.y;
      if (dx * dx + dy * dy < 8 * 8 || creature.stateTimer <= 0) {
        if (creature.hunger < 28 && world.rng() < 0.25) {
          creature.state = 'resting';
          creature.stateTimer = randRange(world.rng, 1.4, 2.8);
        } else {
          pickWanderTarget(creature, world);
        }
      }
    }
  }

  if (creature.state !== 'eating') {
    const dx = desiredX - creature.x;
    const dy = desiredY - creature.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.5) {
      let targetVx = (dx / dist) * speed;
      let targetVy = (dy / dist) * speed;
      if (creature.state === 'roaming') {
        targetVy += Math.sin(world.time * 1.6 + creature.id * 1.9) * 5.5 * speedScale;
        const nudge = computeFishSchoolNudge(creature, world);
        targetVx += nudge.nx;
        targetVy += nudge.ny;
      }
      const steer = 1 - Math.exp(-(creature.state === 'foraging' ? 6.5 : 3.2) * dt);
      creature.vx += (targetVx - creature.vx) * steer;
      creature.vy += (targetVy - creature.vy) * steer;
    }
  }

  const { minX, maxX } = horizontalBoundsFor('fish', world.width);
  creature.x = clamp(creature.x + creature.vx * dt, minX, maxX);
  creature.y = clamp(creature.y + creature.vy * dt, minY, maxY);

  if (Math.abs(creature.vx) > 2.2) {
    creature.facing = creature.vx >= 0 ? 1 : -1;
  }

  const swimTempo = 4.2 + Math.hypot(creature.vx, creature.vy) * 0.14;
  creature.phase += swimTempo * dt;
}

function updateCrab(
  creature: Creature,
  world: AquariumWorld,
  dt: number,
  speedScale: number,
  targetPellet: Pellet | null,
): void {
  const floor = seabedY(world.height);
  const homeY = floor - 5 * creature.size;
  creature.y = homeY;
  creature.vy = 0;

  if (creature.state === 'eating') {
    creature.vx *= Math.exp(-8 * dt);
    creature.phase += 11 * dt;
    return;
  }

  let desiredX = creature.targetX;
  let speed = 32 * speedScale;

  if (targetPellet !== null) {
    creature.state = 'foraging';
    creature.targetPelletId = targetPellet.id;
    desiredX = targetPellet.x;
    speed = (creature.hunger >= HUNGRY_THRESHOLD ? 66 : 48) * speedScale;

    const dx = Math.abs(desiredX - creature.x);
    const dy = Math.abs(targetPellet.y - homeY);
    if (dx <= 17 * creature.size && (targetPellet.settled || dy <= 18 * creature.size)) {
      consumePellet(creature, targetPellet, world);
      return;
    }
  } else {
    creature.targetPelletId = null;
    if (creature.state === 'foraging') {
      creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
      pickWanderTarget(creature, world);
    }

    if (creature.state === 'resting') {
      creature.vx *= Math.exp(-8 * dt);
      creature.phase += 2.2 * dt;
      if (creature.hunger >= HUNGRY_THRESHOLD || creature.stateTimer <= 0) {
        creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
        pickWanderTarget(creature, world);
      }
      return;
    }

    creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
    if (creature.state === 'hungry') speed = 40 * speedScale;

    if (Math.abs(desiredX - creature.x) < 6 || creature.stateTimer <= 0) {
      if (creature.hunger < 40 && world.rng() < 0.35) {
        creature.state = 'resting';
        creature.stateTimer = randRange(world.rng, 1.4, 3.2);
        return;
      }
      pickWanderTarget(creature, world);
      desiredX = creature.targetX;
    }
  }

  const dx = desiredX - creature.x;
  const dir = dx === 0 ? creature.facing : dx > 0 ? 1 : -1;
  const targetVx = Math.abs(dx) < 3 ? 0 : dir * speed;
  creature.vx += (targetVx - creature.vx) * (1 - Math.exp(-9 * dt));
  const { minX, maxX } = horizontalBoundsFor('crab', world.width);
  creature.x = clamp(creature.x + creature.vx * dt, minX, maxX);
  if (Math.abs(creature.vx) > 2) {
    creature.facing = creature.vx >= 0 ? 1 : -1;
  }
  creature.phase += (2.5 + Math.abs(creature.vx) * 0.24) * dt;
}

function updateJellyfish(
  creature: Creature,
  world: AquariumWorld,
  dt: number,
  speedScale: number,
  targetPellet: Pellet | null,
): void {
  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);
  const minY = top + 14;
  const maxY = Math.max(minY + 10, floor - 18);

  const { minX, maxX } = horizontalBoundsFor('jellyfish', world.width);

  if (creature.state === 'eating') {
    creature.vx *= Math.exp(-3 * dt);
    creature.vy *= Math.exp(-3 * dt);
    creature.pulseEnergy = Math.max(0, creature.pulseEnergy - 1.8 * dt);
    creature.phase += 4.5 * dt;
    creature.x = clamp(creature.x + creature.vx * dt, minX, maxX);
    creature.y = clamp(creature.y + creature.vy * dt, minY, maxY);
    return;
  }

  if (targetPellet !== null) {
    creature.state = 'foraging';
    creature.targetPelletId = targetPellet.id;
    creature.targetX = targetPellet.x;
    creature.targetY = targetPellet.y;

    const dx = targetPellet.x - creature.x;
    const dy = targetPellet.y - creature.y;
    const eatRadius = 17 * creature.size;
    if (dx * dx + dy * dy <= eatRadius * eatRadius) {
      consumePellet(creature, targetPellet, world);
      return;
    }
  } else {
    creature.targetPelletId = null;
    if (creature.state === 'foraging') {
      creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
      pickWanderTarget(creature, world);
    } else if (creature.state === 'resting') {
      if (creature.hunger >= HUNGRY_THRESHOLD || creature.stateTimer <= 0) {
        creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
        pickWanderTarget(creature, world);
      }
    } else {
      creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
      const dx = creature.targetX - creature.x;
      const dy = creature.targetY - creature.y;
      if (dx * dx + dy * dy < 10 * 10 || creature.stateTimer <= 0) {
        if (creature.hunger < 25 && world.rng() < 0.22) {
          creature.state = 'resting';
          creature.stateTimer = randRange(world.rng, 1.8, 3.4);
        } else {
          pickWanderTarget(creature, world);
        }
      }
    }
  }

  creature.pulseTimer -= dt * speedScale;
  if (creature.pulseTimer <= 0) {
    const foraging = creature.state === 'foraging';
    const resting = creature.state === 'resting';
    creature.pulseTimer = foraging
      ? randRange(world.rng, 0.55, 0.85)
      : resting
        ? randRange(world.rng, 1.8, 2.5)
        : randRange(world.rng, 1.15, 1.7);
    creature.pulseEnergy = 1;

    const dx = creature.targetX - creature.x;
    const dy = creature.targetY - creature.y;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const thrust = (foraging ? 48 : resting ? 18 : 32) * speedScale;
    creature.vx += (dx / dist) * thrust * 0.72;
    creature.vy += (dy / dist) * thrust - 8 * speedScale;
  }

  creature.pulseEnergy = Math.max(0, creature.pulseEnergy - 1.5 * dt);
  const drag = Math.exp(-1.9 * dt);
  creature.vx *= drag;
  creature.vy = creature.vy * drag + 8.5 * dt * speedScale;

  creature.x = clamp(creature.x + creature.vx * dt, minX, maxX);
  creature.y = clamp(creature.y + creature.vy * dt, minY, maxY);
  if (creature.y >= maxY - 1 && creature.vy > 0) creature.vy = 0;

  if (Math.abs(creature.vx) > 1.5) {
    creature.facing = creature.vx >= 0 ? 1 : -1;
  }
  creature.phase += (2.4 + creature.pulseEnergy * 3.5) * dt;
}

function updateSeahorse(
  creature: Creature,
  world: AquariumWorld,
  dt: number,
  speedScale: number,
  targetPellet: Pellet | null,
): void {
  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);
  const minY = top + 16;
  const maxY = Math.max(minY + 10, floor - 16);
  const { minX, maxX } = horizontalBoundsFor('seahorse', world.width);

  let desiredX = creature.targetX;
  let desiredY = creature.targetY;
  let speed = 15 * speedScale;

  if (creature.state === 'eating') {
    creature.vx *= Math.exp(-5 * dt);
    creature.vy *= Math.exp(-5 * dt);
    creature.phase += 9 * dt;
    creature.x = clamp(creature.x + creature.vx * dt, minX, maxX);
    creature.y = clamp(creature.y + creature.vy * dt, minY, maxY);
    return;
  }

  if (targetPellet !== null) {
    creature.state = 'foraging';
    creature.targetPelletId = targetPellet.id;
    desiredX = targetPellet.x;
    desiredY = targetPellet.y;
    speed = (creature.hunger >= HUNGRY_THRESHOLD ? 32 : 23) * speedScale;

    const dx = desiredX - creature.x;
    const dy = desiredY - creature.y;
    const eatRadius = 15 * creature.size;
    if (dx * dx + dy * dy <= eatRadius * eatRadius) {
      consumePellet(creature, targetPellet, world);
      return;
    }
  } else {
    creature.targetPelletId = null;
    if (creature.state === 'foraging') {
      creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
      pickWanderTarget(creature, world);
    } else if (creature.state === 'resting') {
      speed = 4 * speedScale;
      if (creature.hunger >= HUNGRY_THRESHOLD || creature.stateTimer <= 0) {
        creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
        pickWanderTarget(creature, world);
      }
    } else {
      creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
      if (creature.state === 'hungry') speed = 21 * speedScale;

      const dx = desiredX - creature.x;
      const dy = desiredY - creature.y;
      if (dx * dx + dy * dy < 8 * 8 || creature.stateTimer <= 0) {
        if (creature.hunger < 38 && world.rng() < 0.35) {
          creature.state = 'resting';
          creature.stateTimer = randRange(world.rng, 1.8, 3.8);
        } else {
          pickWanderTarget(creature, world);
        }
      }
    }
  }

  const dx = desiredX - creature.x;
  const dy = desiredY - creature.y;
  const dist = Math.hypot(dx, dy);
  if (dist > 0.5) {
    const bobVy = Math.sin(world.time * 2.1 + creature.id * 1.3) * 4.5 * speedScale;
    const targetVx = (dx / dist) * speed;
    const targetVy = (dy / dist) * speed + bobVy;
    const steer = 1 - Math.exp(-(creature.state === 'foraging' ? 4.5 : 2.2) * dt);
    creature.vx += (targetVx - creature.vx) * steer;
    creature.vy += (targetVy - creature.vy) * steer;
  }

  creature.x = clamp(creature.x + creature.vx * dt, minX, maxX);
  creature.y = clamp(creature.y + creature.vy * dt, minY, maxY);
  if (Math.abs(creature.vx) > 1.4) {
    creature.facing = creature.vx >= 0 ? 1 : -1;
  }
  creature.phase += (5.5 + Math.hypot(creature.vx, creature.vy) * 0.16) * dt;
}

type CreatureUpdater = (
  creature: Creature,
  world: AquariumWorld,
  dt: number,
  speedScale: number,
  targetPellet: Pellet | null,
) => void;

const CREATURE_UPDATERS: Record<CreatureSpecies, CreatureUpdater> = {
  fish: updateFish,
  crab: updateCrab,
  jellyfish: updateJellyfish,
  seahorse: updateSeahorse,
};

const BASE_HUNGER_RATES: Record<CreatureSpecies, number> = {
  fish: 1.8,
  crab: 1.4,
  jellyfish: 1.25,
  seahorse: 1.35,
};

export function stepAquariumWorld(world: AquariumWorld, dtRaw: number, settings: AquariumSettings): void {
  const dt = Math.min(Math.max(dtRaw, 0), 0.08);
  if (dt <= 0) return;

  const speedScale = settings.activitySpeed;
  const hungerScale = settings.hungerRate;
  const top = waterSurfaceY(world.height);
  const floor = seabedY(world.height);

  world.time += dt * speedScale;

  for (let i = world.ripples.length - 1; i >= 0; i--) {
    const r = world.ripples[i];
    if (r === undefined) continue;
    r.radius += 38 * dt;
    r.alpha = Math.max(0, 0.72 * (1 - r.radius / r.maxRadius));
    if (r.radius >= r.maxRadius || r.alpha <= 0.01) {
      world.ripples.splice(i, 1);
    }
  }

  for (let i = world.pellets.length - 1; i >= 0; i--) {
    const p = world.pellets[i];
    if (p === undefined) continue;
    p.age += dt;
    if (p.eaten || p.age >= p.maxAge) {
      world.pellets.splice(i, 1);
      continue;
    }
    if (!p.settled) {
      p.wobblePhase += 3.2 * dt;
      p.y += p.vy * dt;
      p.x = clamp(p.x + Math.sin(p.wobblePhase) * 6 * dt, 2, Math.max(4, world.width - 2));
      if (p.y >= floor - 2) {
        p.y = floor - 2;
        p.vy = 0;
        p.settled = true;
      }
    }
  }

  for (const b of world.bubbles) {
    b.wobblePhase += 2.6 * dt;
    b.y -= b.vy * dt * speedScale;
    b.x += Math.sin(b.wobblePhase) * 4 * dt;
    if (b.y <= top + 2) {
      const nextBubble = spawnBubble(world);
      b.x = nextBubble.x;
      b.y = floor - 3;
      b.alpha = nextBubble.alpha;
    }
  }

  for (const m of world.motes) {
    m.phase += 1.2 * dt;
    m.x += (m.vx + Math.sin(m.phase) * 2.5) * dt * speedScale;
    m.y += (m.vy + Math.cos(m.phase * 0.8) * 1.8) * dt * speedScale;
    if (m.x < 2) m.x = world.width - 3;
    else if (m.x > world.width - 2) m.x = 3;
    if (m.y < top + 5) m.y = floor - 8;
    else if (m.y > floor - 5) m.y = top + 7;
  }

  for (const creature of world.creatures) {
    const baseHungerRate = BASE_HUNGER_RATES[creature.species];
    if (creature.state !== 'eating') {
      creature.hunger = Math.min(100, creature.hunger + baseHungerRate * hungerScale * dt);
    }

    creature.stateTimer -= dt;
    if (creature.state === 'eating' && creature.stateTimer <= 0) {
      creature.state = creature.hunger >= HUNGRY_THRESHOLD ? 'hungry' : 'roaming';
      pickWanderTarget(creature, world);
    }

    const targetPellet = creature.state === 'eating' ? null : findBestPelletFor(creature, world);
    CREATURE_UPDATERS[creature.species](creature, world, dt, speedScale, targetPellet);
  }
}

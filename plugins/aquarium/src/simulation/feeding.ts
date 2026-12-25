import { clamp } from '@dirijen/web-sdk';
import {
  HUNGRY_THRESHOLD,
  MAX_PELLETS,
  MAX_RIPPLES,
  MILD_FORAGE_THRESHOLD,
  PELLET_NUTRITION,
} from './constants.ts';
import { horizontalBoundsFor, randRange, seabedY, waterSurfaceY } from './geometry.ts';
import type { AquariumWorld, Creature, Pellet } from './types.ts';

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

export function findBestPelletFor(creature: Creature, world: AquariumWorld): Pellet | null {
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

export function pickWanderTarget(creature: Creature, world: AquariumWorld): void {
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

export function consumePellet(creature: Creature, pellet: Pellet, world: AquariumWorld): void {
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

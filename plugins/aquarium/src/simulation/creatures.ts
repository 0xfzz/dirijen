import { clamp } from '@dirijen/web-sdk';
import { HUNGRY_THRESHOLD } from './constants.ts';
import { consumePellet, pickWanderTarget } from './feeding.ts';
import { horizontalBoundsFor, randRange, seabedY, waterSurfaceY } from './geometry.ts';
import type { AquariumWorld, Creature, CreatureSpecies, Pellet } from './types.ts';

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

export const CREATURE_UPDATERS: Record<CreatureSpecies, CreatureUpdater> = {
  fish: updateFish,
  crab: updateCrab,
  jellyfish: updateJellyfish,
  seahorse: updateSeahorse,
};

export const BASE_HUNGER_RATES: Record<CreatureSpecies, number> = {
  fish: 1.8,
  crab: 1.4,
  jellyfish: 1.25,
  seahorse: 1.35,
};

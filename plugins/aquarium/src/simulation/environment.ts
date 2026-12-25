import { clamp } from '@dirijen/web-sdk';
import type { AquariumSettings } from '../shared.ts';
import { HUNGRY_THRESHOLD } from './constants.ts';
import { BASE_HUNGER_RATES, CREATURE_UPDATERS } from './creatures.ts';
import { findBestPelletFor, pickWanderTarget } from './feeding.ts';
import { horizontalBoundsFor, seabedY, waterSurfaceY } from './geometry.ts';
import { spawnBubble } from './spawning.ts';
import type { AquariumWorld } from './types.ts';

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

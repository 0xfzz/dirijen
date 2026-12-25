import type { AquariumSettings } from '../shared.ts';
import { BUBBLE_POOL_SIZE, MOTE_POOL_SIZE, PLANT_COUNT } from './constants.ts';
import { syncAquariumPopulation } from './population.ts';
import { createSeaPlants, spawnBubble, spawnMote } from './spawning.ts';
import type { AquariumWorld } from './types.ts';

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

export {
  BUBBLE_POOL_SIZE,
  HUNGRY_THRESHOLD,
  MAX_PELLETS,
  MAX_RIPPLES,
  MILD_FORAGE_THRESHOLD,
  MOTE_POOL_SIZE,
  PELLET_NUTRITION,
  PLANT_COUNT,
} from './simulation/constants.ts';
export { resizeAquariumWorld, stepAquariumWorld } from './simulation/environment.ts';
export { dropPellet, sprinklePellets } from './simulation/feeding.ts';
export { seabedY, waterSurfaceY } from './simulation/geometry.ts';
export { syncAquariumPopulation } from './simulation/population.ts';
export { restoreAquariumSnapshot, serializeAquariumSnapshot } from './simulation/snapshot.ts';
export type {
  AquariumSnapshotCreature,
  AquariumSnapshotPellet,
  AquariumWorld,
  AquariumWorldSnapshot,
  Bubble,
  Creature,
  CreatureSpecies,
  CreatureState,
  Pellet,
  PlantKind,
  Ripple,
  SeaPlant,
  WaterMote,
} from './simulation/types.ts';
export { createAquariumWorld } from './simulation/world.ts';

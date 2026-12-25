import type { AquariumSettings } from '../shared.ts';
import { createCreature } from './spawning.ts';
import type { AquariumWorld, CreatureSpecies } from './types.ts';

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

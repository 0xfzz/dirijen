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

import type { CreatureSpecies } from './types.ts';

export function horizontalBoundsFor(species: CreatureSpecies, width: number): { minX: number; maxX: number } {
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

export function randRange(rng: () => number, min: number, max: number): number {
  return min + (max - min) * rng();
}

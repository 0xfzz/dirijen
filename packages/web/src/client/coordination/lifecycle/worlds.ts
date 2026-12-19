/**
 * Declarative stage scene registry: four built-in skins plus plugin-contributed
 * `coordination.crewWorld` extension points rendered live in the customizer.
 */

import { type CrewWorldSpec, crewWorldExtensionPoint } from '@dirijen/web-sdk/client';
import { useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { useMemo } from 'react';

export const BUILTIN_CREW_WORLDS: readonly CrewWorldSpec[] = [
  {
    id: 'studio',
    label: 'Minimal Studio',
    shortLabel: 'Studio',
    description: 'Clean matte surface with a soft spotlight and crisp beam arcs.',
    arcStyle: 'beam',
    layoutPreset: 'studio',
    order: 10,
  },
  {
    id: 'orbit',
    label: 'Paper Orbit',
    shortLabel: 'Orbit',
    description: 'Cozy curved horizon with delicate orbital tracks.',
    arcStyle: 'dashed',
    layoutPreset: 'orbit',
    order: 20,
  },
  {
    id: 'campfire',
    label: 'Campfire',
    shortLabel: 'Campfire',
    description: 'Warm gathering spot where done agents step back to relax.',
    arcStyle: 'sparkle',
    layoutPreset: 'campfire',
    order: 30,
  },
  {
    id: 'ambient',
    label: 'Ambient Scene Match',
    shortLabel: 'Ambient',
    description: 'Blends into the active workspace background with soft drifting accents.',
    arcStyle: 'paper-plane',
    layoutPreset: 'studio',
    order: 40,
  },
];

export function mergeCrewWorlds(contributed: readonly CrewWorldSpec[]): readonly CrewWorldSpec[] {
  const byId = new Map<string, CrewWorldSpec>();
  for (const world of BUILTIN_CREW_WORLDS) byId.set(world.id, world);
  for (const world of contributed) byId.set(world.id, world);
  return [...byId.values()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
}

export function resolveCrewWorld(id: string | undefined, worlds: readonly CrewWorldSpec[]): CrewWorldSpec {
  if (id === 'ambient') {
    const ambientPluginWorld = worlds.find((world) => world.ambient === true);
    if (ambientPluginWorld !== undefined) return ambientPluginWorld;
  }
  const found = id !== undefined ? worlds.find((world) => world.id === id) : undefined;
  return (
    found ??
    worlds[0] ??
    BUILTIN_CREW_WORLDS[0] ?? {
      id: 'studio',
      label: 'Minimal Studio',
    }
  );
}

export function useCrewWorlds(): readonly CrewWorldSpec[] {
  const contributions = useExtensionContributions(crewWorldExtensionPoint);
  return useMemo(() => mergeCrewWorlds(contributions.map((entry) => entry.spec)), [contributions]);
}

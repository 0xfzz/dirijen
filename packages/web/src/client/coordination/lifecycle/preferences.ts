/**
 * Persisted personalization for the interactive agent lifecycle UI.
 * One tiny store keeps the dock, stage, inline chat updates, and Appearance
 * settings in sync.
 */

import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  writeJsonStorage,
} from '@dirijen/web-sdk/client';
import { useSyncExternalStore } from 'react';
import { CREW_PREFERENCES_STORAGE_KEY } from '../../lib/storage-keys.ts';

export { CREW_PREFERENCES_STORAGE_KEY };

export type CrewVisibleMode = 'pill' | 'dock' | 'stage';
export type CrewMode = CrewVisibleMode | 'off';
export type CrewPosition = 'composer' | 'header' | 'float';
export type CrewFloatCorner = 'bottom-right' | 'top-right' | 'bottom-left';
export type CrewMotion = 'lively' | 'calm' | 'still';
export type CrewLabels = 'hover' | 'active' | 'always';
export type CrewSettled = 'dim' | 'fold' | 'hide';
export type CrewStoryStripMode = 'rich' | 'compact' | 'plain' | 'hidden';

export interface CrewPreferences {
  readonly mode: CrewMode;
  /** Last visible strip view, restored when toggling Off -> On. */
  readonly lastVisibleMode: CrewVisibleMode;
  readonly position: CrewPosition;
  readonly floatCorner: CrewFloatCorner;
  readonly world: string;
  readonly motion: CrewMotion;
  readonly labels: CrewLabels;
  readonly settled: CrewSettled;
  readonly storyStrip: CrewStoryStripMode;
  readonly roleFlair: boolean;
  readonly sound: boolean;
}

export const DEFAULT_CREW_PREFERENCES: CrewPreferences = {
  mode: 'dock',
  lastVisibleMode: 'dock',
  position: 'composer',
  floatCorner: 'bottom-right',
  world: 'studio',
  motion: 'lively',
  labels: 'hover',
  settled: 'dim',
  storyStrip: 'rich',
  roleFlair: false,
  sound: false,
};

const VISIBLE_MODES: readonly CrewVisibleMode[] = ['pill', 'dock', 'stage'];
const MODES: readonly CrewMode[] = ['pill', 'dock', 'stage', 'off'];
const POSITIONS: readonly CrewPosition[] = ['composer', 'header', 'float'];
const FLOAT_CORNERS: readonly CrewFloatCorner[] = ['bottom-right', 'top-right', 'bottom-left'];
const MOTIONS: readonly CrewMotion[] = ['lively', 'calm', 'still'];
const LABEL_MODES: readonly CrewLabels[] = ['hover', 'active', 'always'];
const SETTLED_MODES: readonly CrewSettled[] = ['dim', 'fold', 'hide'];
const STORY_MODES: readonly CrewStoryStripMode[] = ['rich', 'compact', 'plain', 'hidden'];
const LEGACY_STORY_MODES: Readonly<Record<string, CrewStoryStripMode>> = {
  off: 'hidden',
};

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function resolveCrewPreferences(raw: unknown): CrewPreferences {
  const source =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const mode = pickEnum(source['mode'], MODES, DEFAULT_CREW_PREFERENCES.mode);
  const legacyStory =
    typeof source['storyStrip'] === 'string' ? LEGACY_STORY_MODES[source['storyStrip']] : undefined;
  const storyStrip =
    legacyStory ?? pickEnum(source['storyStrip'], STORY_MODES, DEFAULT_CREW_PREFERENCES.storyStrip);
  return {
    mode,
    lastVisibleMode:
      mode === 'off'
        ? pickEnum(source['lastVisibleMode'], VISIBLE_MODES, DEFAULT_CREW_PREFERENCES.lastVisibleMode)
        : mode,
    position: pickEnum(source['position'], POSITIONS, DEFAULT_CREW_PREFERENCES.position),
    floatCorner: pickEnum(source['floatCorner'], FLOAT_CORNERS, DEFAULT_CREW_PREFERENCES.floatCorner),
    world:
      typeof source['world'] === 'string' && source['world'].trim() !== ''
        ? source['world'].trim()
        : DEFAULT_CREW_PREFERENCES.world,
    motion: pickEnum(source['motion'], MOTIONS, DEFAULT_CREW_PREFERENCES.motion),
    labels: pickEnum(source['labels'], LABEL_MODES, DEFAULT_CREW_PREFERENCES.labels),
    settled: pickEnum(source['settled'], SETTLED_MODES, DEFAULT_CREW_PREFERENCES.settled),
    storyStrip,
    roleFlair: typeof source['roleFlair'] === 'boolean' ? source['roleFlair'] : false,
    sound: typeof source['sound'] === 'boolean' ? source['sound'] : false,
  };
}

let cached: CrewPreferences | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** Read preferences; explicit storage bypasses the browser singleton cache (tests/tools). */
export function readCrewPreferences(storage?: KeyValueStorage): CrewPreferences {
  if (storage !== undefined) {
    return resolveCrewPreferences(readJsonStorage(storage, CREW_PREFERENCES_STORAGE_KEY));
  }
  if (cached === null) {
    cached = resolveCrewPreferences(readJsonStorage(createBrowserStorage(), CREW_PREFERENCES_STORAGE_KEY));
  }
  return cached;
}

/** Write a full preference object; explicit storage writes directly (tests/tools). */
export function writeCrewPreferences(next: CrewPreferences, storage?: KeyValueStorage): CrewPreferences {
  const resolved = resolveCrewPreferences(next);
  if (storage !== undefined) {
    writeJsonStorage(storage, CREW_PREFERENCES_STORAGE_KEY, resolved);
    return resolved;
  }
  cached = resolved;
  writeJsonStorage(createBrowserStorage(), CREW_PREFERENCES_STORAGE_KEY, resolved);
  notify();
  return resolved;
}

export function patchCrewPreferences(patch: Partial<CrewPreferences>): CrewPreferences {
  const current = readCrewPreferences();
  let nextPatch: Partial<CrewPreferences> = { ...patch };
  // Hiding the strip also calms inline updates to plain text until
  // the user explicitly picks another Chat updates mode.
  if (
    patch.mode === 'off' &&
    current.mode !== 'off' &&
    nextPatch.storyStrip === undefined &&
    (current.storyStrip === 'rich' || current.storyStrip === 'compact')
  ) {
    nextPatch = { ...nextPatch, storyStrip: 'plain' };
  }
  return writeCrewPreferences({ ...current, ...nextPatch });
}

export function resetCrewPreferences(storage?: KeyValueStorage): CrewPreferences {
  return writeCrewPreferences(DEFAULT_CREW_PREFERENCES, storage);
}

export function setCrewStripVisible(visible: boolean): CrewPreferences {
  const current = readCrewPreferences();
  if (visible) {
    if (current.mode !== 'off') return current;
    return patchCrewPreferences({ mode: current.lastVisibleMode });
  }
  if (current.mode === 'off') return current;
  return patchCrewPreferences({ mode: 'off' });
}

export function hideCrewStrip(): CrewPreferences {
  return setCrewStripVisible(false);
}

export function toggleCrewStripVisible(): CrewPreferences {
  return setCrewStripVisible(readCrewPreferences().mode === 'off');
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCrewPreferences(): CrewPreferences {
  return useSyncExternalStore(
    subscribe,
    () => readCrewPreferences(),
    () => DEFAULT_CREW_PREFERENCES,
  );
}

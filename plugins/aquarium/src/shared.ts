import {
  type ComposerBackdropContext,
  clamp,
  isRecord,
  parseComposerBackdropContext,
} from '@dirijen/web-sdk';

export const PLUGIN_ID = 'aquarium';
export const FEED_COMMAND_ID = `${PLUGIN_ID}.feed`;
export const AQUARIUM_STORAGE_KEY = 'world-state-v1';

export interface AquariumStoragePort {
  getSync(key: string): unknown;
  set(key: string, value: unknown): Promise<void> | void;
}

export interface AquariumSettings {
  readonly enabled: boolean;
  readonly fishCount: number;
  readonly crabCount: number;
  readonly jellyfishCount: number;
  readonly seahorseCount: number;
  readonly hungerRate: number;
  readonly activitySpeed: number;
  readonly waterOpacity: number;
  readonly targetFps: number;
  readonly showHungerIndicators: boolean;
}

/**
 * Single typed settings spec for the aquarium plugin. Defaults and ranges here
 * are parity-tested against `dirijen.plugin.json` and drive both `resolveAquariumSettings`
 * and the canonical default snapshot used by restoration.
 */
export const AQUARIUM_SETTINGS_SPEC = {
  enabled: { type: 'boolean', default: false },
  fishCount: { type: 'number', default: 7, minimum: 0, maximum: 18, integer: true },
  crabCount: { type: 'number', default: 3, minimum: 0, maximum: 6, integer: true },
  jellyfishCount: { type: 'number', default: 3, minimum: 0, maximum: 8, integer: true },
  seahorseCount: { type: 'number', default: 2, minimum: 0, maximum: 6, integer: true },
  hungerRate: { type: 'number', default: 1, minimum: 0.2, maximum: 3 },
  activitySpeed: { type: 'number', default: 1, minimum: 0.4, maximum: 2 },
  waterOpacity: { type: 'number', default: 0.36, minimum: 0.15, maximum: 0.85 },
  targetFps: { type: 'number', default: 30, minimum: 15, maximum: 60, integer: true },
  showHungerIndicators: { type: 'boolean', default: true },
} as const;

export const DEFAULT_AQUARIUM_SETTINGS: AquariumSettings = {
  enabled: AQUARIUM_SETTINGS_SPEC.enabled.default,
  fishCount: AQUARIUM_SETTINGS_SPEC.fishCount.default,
  crabCount: AQUARIUM_SETTINGS_SPEC.crabCount.default,
  jellyfishCount: AQUARIUM_SETTINGS_SPEC.jellyfishCount.default,
  seahorseCount: AQUARIUM_SETTINGS_SPEC.seahorseCount.default,
  hungerRate: AQUARIUM_SETTINGS_SPEC.hungerRate.default,
  activitySpeed: AQUARIUM_SETTINGS_SPEC.activitySpeed.default,
  waterOpacity: AQUARIUM_SETTINGS_SPEC.waterOpacity.default,
  targetFps: AQUARIUM_SETTINGS_SPEC.targetFps.default,
  showHungerIndicators: AQUARIUM_SETTINGS_SPEC.showHungerIndicators.default,
};

/** Persistence cadence for aquarium world snapshots (ms). */
export const AQUARIUM_SAVE_INTERVAL_MS = 3000;

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return clamp(value, min, max);
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(clampNumber(value, fallback, min, max));
}

export function resolveAquariumSettings(raw: unknown): AquariumSettings {
  const source: Readonly<Record<string, unknown>> = isRecord(raw) ? raw : {};
  const spec = AQUARIUM_SETTINGS_SPEC;
  return {
    enabled: typeof source['enabled'] === 'boolean' ? source['enabled'] : spec.enabled.default,
    fishCount: clampInt(
      source['fishCount'],
      spec.fishCount.default,
      spec.fishCount.minimum,
      spec.fishCount.maximum,
    ),
    crabCount: clampInt(
      source['crabCount'],
      spec.crabCount.default,
      spec.crabCount.minimum,
      spec.crabCount.maximum,
    ),
    jellyfishCount: clampInt(
      source['jellyfishCount'],
      spec.jellyfishCount.default,
      spec.jellyfishCount.minimum,
      spec.jellyfishCount.maximum,
    ),
    seahorseCount: clampInt(
      source['seahorseCount'],
      spec.seahorseCount.default,
      spec.seahorseCount.minimum,
      spec.seahorseCount.maximum,
    ),
    hungerRate: clampNumber(
      source['hungerRate'],
      spec.hungerRate.default,
      spec.hungerRate.minimum,
      spec.hungerRate.maximum,
    ),
    activitySpeed: clampNumber(
      source['activitySpeed'],
      spec.activitySpeed.default,
      spec.activitySpeed.minimum,
      spec.activitySpeed.maximum,
    ),
    waterOpacity: clampNumber(
      source['waterOpacity'],
      spec.waterOpacity.default,
      spec.waterOpacity.minimum,
      spec.waterOpacity.maximum,
    ),
    targetFps: clampInt(
      source['targetFps'],
      spec.targetFps.default,
      spec.targetFps.minimum,
      spec.targetFps.maximum,
    ),
    showHungerIndicators:
      typeof source['showHungerIndicators'] === 'boolean'
        ? source['showHungerIndicators']
        : spec.showHungerIndicators.default,
  };
}

export type { ComposerBackdropContext };

/**
 * Decode the host's `composer.backdrop` slot payload through the shared
 * typed decoder (malformed fields degrade to safe defaults).
 */
export function readComposerBackdropContext(raw: unknown): ComposerBackdropContext {
  return parseComposerBackdropContext(raw);
}

export type AquariumFeedListener = (sessionId: string | undefined) => void;

export const PLUGIN_ID = 'aquarium';
export const FEED_COMMAND_ID = `${PLUGIN_ID}.feed`;
export const AQUARIUM_STORAGE_KEY = 'world-state-v1';

export interface AquariumStoragePort {
  getSync<T = unknown>(key: string): T | undefined;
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

export const DEFAULT_AQUARIUM_SETTINGS: AquariumSettings = {
  enabled: true,
  fishCount: 7,
  crabCount: 3,
  jellyfishCount: 3,
  seahorseCount: 2,
  hungerRate: 1,
  activitySpeed: 1,
  waterOpacity: 0.36,
  targetFps: 30,
  showHungerIndicators: true,
};

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(clampNumber(value, fallback, min, max));
}

export function resolveAquariumSettings(
  raw: Readonly<Record<string, unknown>> | undefined,
): AquariumSettings {
  const source = raw ?? {};
  return {
    enabled: typeof source['enabled'] === 'boolean' ? source['enabled'] : DEFAULT_AQUARIUM_SETTINGS.enabled,
    fishCount: clampInt(source['fishCount'], DEFAULT_AQUARIUM_SETTINGS.fishCount, 0, 18),
    crabCount: clampInt(source['crabCount'], DEFAULT_AQUARIUM_SETTINGS.crabCount, 0, 6),
    jellyfishCount: clampInt(source['jellyfishCount'], DEFAULT_AQUARIUM_SETTINGS.jellyfishCount, 0, 8),
    seahorseCount: clampInt(source['seahorseCount'], DEFAULT_AQUARIUM_SETTINGS.seahorseCount, 0, 6),
    hungerRate: clampNumber(source['hungerRate'], DEFAULT_AQUARIUM_SETTINGS.hungerRate, 0.2, 3),
    activitySpeed: clampNumber(source['activitySpeed'], DEFAULT_AQUARIUM_SETTINGS.activitySpeed, 0.4, 2),
    waterOpacity: clampNumber(source['waterOpacity'], DEFAULT_AQUARIUM_SETTINGS.waterOpacity, 0.15, 0.85),
    targetFps: clampInt(source['targetFps'], DEFAULT_AQUARIUM_SETTINGS.targetFps, 15, 60),
    showHungerIndicators:
      typeof source['showHungerIndicators'] === 'boolean'
        ? source['showHungerIndicators']
        : DEFAULT_AQUARIUM_SETTINGS.showHungerIndicators,
  };
}

export interface ComposerBackdropContext {
  readonly sessionId?: string;
  readonly session?: {
    readonly id?: string;
  } | null;
  readonly busy?: boolean;
}

export function readComposerBackdropContext(raw: unknown): ComposerBackdropContext {
  if (typeof raw !== 'object' || raw === null) return {};
  return raw as ComposerBackdropContext;
}

export type AquariumFeedListener = (sessionId: string | undefined) => void;

const feedListeners = new Set<AquariumFeedListener>();

export function subscribeAquariumFeed(listener: AquariumFeedListener): () => void {
  feedListeners.add(listener);
  return () => {
    feedListeners.delete(listener);
  };
}

export function triggerAquariumFeed(sessionId?: string): void {
  for (const listener of feedListeners) {
    listener(sessionId);
  }
}

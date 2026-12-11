import { AQUARIUM_STORAGE_KEY, type AquariumSettings, type AquariumStoragePort } from './shared.ts';
import {
  type AquariumWorld,
  createAquariumWorld,
  dropPellet,
  resizeAquariumWorld,
  restoreAquariumSnapshot,
  serializeAquariumSnapshot,
  sprinklePellets,
  stepAquariumWorld,
  syncAquariumPopulation,
} from './simulation.ts';

const SAVE_INTERVAL_MS = 3000;

interface ViewportSize {
  width: number;
  height: number;
}

let sharedWorld: AquariumWorld | null = null;
let storagePort: AquariumStoragePort | null = null;
let hydratedFromStorage = false;
let lastStepMs = 0;
let lastSaveMs = 0;
const viewports = new Map<symbol, ViewportSize>();

function canonicalSize(fallbackW: number, fallbackH: number): ViewportSize {
  let maxW = Math.max(80, Math.round(fallbackW));
  let maxH = Math.max(60, Math.round(fallbackH));
  if (viewports.size === 0) return { width: maxW, height: maxH };

  maxW = 80;
  maxH = 60;
  for (const size of viewports.values()) {
    if (size.width > maxW) maxW = size.width;
    if (size.height > maxH) maxH = size.height;
  }
  return { width: maxW, height: maxH };
}

function hydrateWorldIfReady(world: AquariumWorld, settings: AquariumSettings): void {
  if (hydratedFromStorage || storagePort === null) return;
  hydratedFromStorage = true;
  try {
    const saved = storagePort.getSync(AQUARIUM_STORAGE_KEY);
    if (saved !== undefined) {
      restoreAquariumSnapshot(world, saved, settings);
    }
  } catch {
    // Ignore malformed or unavailable local storage cleanly.
  }
}

export function attachAquariumStorage(port: AquariumStoragePort | null): void {
  storagePort = port;
  hydratedFromStorage = false;
  if (sharedWorld !== null && port !== null) {
    // Wait for next acquire or hydrate lazily if needed; clear flag so reload can apply on fresh boot.
    try {
      const saved = port.getSync(AQUARIUM_STORAGE_KEY);
      if (saved !== undefined && sharedWorld.time === 0) {
        restoreAquariumSnapshot(sharedWorld, saved, {
          enabled: true,
          fishCount: sharedWorld.creatures.filter((c) => c.species === 'fish').length,
          crabCount: sharedWorld.creatures.filter((c) => c.species === 'crab').length,
          jellyfishCount: sharedWorld.creatures.filter((c) => c.species === 'jellyfish').length,
          seahorseCount: sharedWorld.creatures.filter((c) => c.species === 'seahorse').length,
          hungerRate: 1,
          activitySpeed: 1,
          waterOpacity: 0.36,
          targetFps: 30,
          showHungerIndicators: true,
        });
      }
      hydratedFromStorage = true;
    } catch {
      hydratedFromStorage = true;
    }
  }
}

export function flushAquariumSnapshot(nowMs = Date.now()): void {
  if (sharedWorld === null || storagePort === null) return;
  lastSaveMs = nowMs;
  try {
    void storagePort.set(AQUARIUM_STORAGE_KEY, serializeAquariumSnapshot(sharedWorld));
  } catch {
    // Ignore storage quota/serialization errors silently.
  }
}

export function acquireSharedAquariumWorld(
  viewportId: symbol,
  width: number,
  height: number,
  settings: AquariumSettings,
): AquariumWorld {
  const safeW = Math.max(80, Math.round(width));
  const safeH = Math.max(60, Math.round(height));
  viewports.set(viewportId, { width: safeW, height: safeH });

  const canonical = canonicalSize(safeW, safeH);
  if (sharedWorld === null) {
    sharedWorld = createAquariumWorld(canonical.width, canonical.height, settings);
    hydrateWorldIfReady(sharedWorld, settings);
  } else {
    hydrateWorldIfReady(sharedWorld, settings);
    resizeAquariumWorld(sharedWorld, canonical.width, canonical.height);
    syncAquariumPopulation(sharedWorld, settings);
  }

  return sharedWorld;
}

export function updateViewportSize(viewportId: symbol, width: number, height: number): void {
  const safeW = Math.max(80, Math.round(width));
  const safeH = Math.max(60, Math.round(height));
  viewports.set(viewportId, { width: safeW, height: safeH });
  if (sharedWorld === null) return;
  const canonical = canonicalSize(safeW, safeH);
  resizeAquariumWorld(sharedWorld, canonical.width, canonical.height);
}

export function releaseAquariumViewport(viewportId: symbol): void {
  viewports.delete(viewportId);
  if (viewports.size === 0) {
    flushAquariumSnapshot();
  }
}

export function syncSharedAquariumSettings(settings: AquariumSettings): void {
  if (sharedWorld === null) return;
  syncAquariumPopulation(sharedWorld, settings);
}

export function stepSharedAquariumWorld(nowMs: number, settings: AquariumSettings): boolean {
  if (sharedWorld === null) return false;
  const minIntervalMs = 1000 / settings.targetFps;
  if (lastStepMs !== 0 && nowMs - lastStepMs < minIntervalMs * 0.85) {
    return false;
  }

  const dtSec = lastStepMs === 0 ? 0.016 : (nowMs - lastStepMs) / 1000;
  lastStepMs = nowMs;
  stepAquariumWorld(sharedWorld, dtSec, settings);

  if (nowMs - lastSaveMs >= SAVE_INTERVAL_MS) {
    flushAquariumSnapshot(nowMs);
  }
  return true;
}

export function dropSharedPellet(
  viewX: number,
  viewY: number,
  viewWidth: number,
  viewHeight: number,
  count = 3,
): void {
  if (sharedWorld === null) return;
  const scaleX = sharedWorld.width / Math.max(1, viewWidth);
  const scaleY = sharedWorld.height / Math.max(1, viewHeight);
  dropPellet(sharedWorld, viewX * scaleX, viewY * scaleY, count);
  flushAquariumSnapshot();
}

export function sprinkleSharedPellets(count = 6): void {
  if (sharedWorld === null) return;
  sprinklePellets(sharedWorld, count);
  flushAquariumSnapshot();
}

export function getSharedAquariumWorld(): AquariumWorld | null {
  return sharedWorld;
}

export function resetSharedAquariumForTest(): void {
  sharedWorld = null;
  storagePort = null;
  hydratedFromStorage = false;
  lastStepMs = 0;
  lastSaveMs = 0;
  viewports.clear();
}

import {
  AQUARIUM_SAVE_INTERVAL_MS,
  AQUARIUM_STORAGE_KEY,
  type AquariumFeedListener,
  type AquariumSettings,
  type AquariumStoragePort,
  DEFAULT_AQUARIUM_SETTINGS,
} from './shared.ts';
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

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface AquariumStoreOptions {
  /** Injectable clock for snapshot timestamps and save throttling (defaults to Date.now). */
  readonly now?: () => number;
  /** Injectable world RNG (defaults to Math.random via `createAquariumWorld`). */
  readonly rng?: () => number;
}

/**
 * Per-plugin-activation aquarium world store. All mutable state (shared world,
 * viewports, hydration/save timestamps, storage port, feed listeners) is owned
 * by this instance so two activations in one process cannot cross-talk.
 */
export class AquariumStore {
  #world: AquariumWorld | null = null;
  #storagePort: AquariumStoragePort | null = null;
  #hydratedFromStorage = false;
  #lastStepMs = 0;
  #lastSaveMs = 0;
  #viewports = new Map<symbol, ViewportSize>();
  #feedListeners = new Set<AquariumFeedListener>();
  readonly #now: () => number;
  readonly #rng: (() => number) | undefined;
  #disposed = false;

  constructor(options: AquariumStoreOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
    this.#rng = options.rng;
  }

  #canonicalSize(fallbackW: number, fallbackH: number): ViewportSize {
    let maxW = Math.max(80, Math.round(fallbackW));
    let maxH = Math.max(60, Math.round(fallbackH));
    if (this.#viewports.size === 0) return { width: maxW, height: maxH };

    maxW = 80;
    maxH = 60;
    for (const size of this.#viewports.values()) {
      if (size.width > maxW) maxW = size.width;
      if (size.height > maxH) maxH = size.height;
    }
    return { width: maxW, height: maxH };
  }

  #hydrateWorldIfReady(world: AquariumWorld, settings: AquariumSettings): void {
    if (this.#hydratedFromStorage || this.#storagePort === null) return;
    this.#hydratedFromStorage = true;
    try {
      const saved = this.#storagePort.getSync(AQUARIUM_STORAGE_KEY);
      if (saved !== undefined) {
        restoreAquariumSnapshot(world, saved, settings);
      }
    } catch {
      // Ignore malformed or unavailable local storage cleanly.
    }
  }

  attachStorage(
    port: AquariumStoragePort | null,
    settings: AquariumSettings = DEFAULT_AQUARIUM_SETTINGS,
  ): void {
    this.#storagePort = port;
    this.#hydratedFromStorage = false;
    if (this.#world !== null && port !== null && this.#world.time === 0) {
      try {
        const saved = port.getSync(AQUARIUM_STORAGE_KEY);
        if (saved !== undefined) restoreAquariumSnapshot(this.#world, saved, settings);
        this.#hydratedFromStorage = true;
      } catch {
        this.#hydratedFromStorage = true;
      }
    }
  }

  flush(nowMs = this.#now()): void {
    if (this.#world === null || this.#storagePort === null) return;
    this.#lastSaveMs = nowMs;
    try {
      void this.#storagePort.set(AQUARIUM_STORAGE_KEY, serializeAquariumSnapshot(this.#world, nowMs));
    } catch {
      // Ignore storage quota/serialization errors silently.
    }
  }

  acquireWorld(viewportId: symbol, width: number, height: number, settings: AquariumSettings): AquariumWorld {
    const safeW = Math.max(80, Math.round(width));
    const safeH = Math.max(60, Math.round(height));
    this.#viewports.set(viewportId, { width: safeW, height: safeH });

    const canonical = this.#canonicalSize(safeW, safeH);
    if (this.#world === null) {
      this.#world =
        this.#rng === undefined
          ? createAquariumWorld(canonical.width, canonical.height, settings)
          : createAquariumWorld(canonical.width, canonical.height, settings, this.#rng);
      this.#hydrateWorldIfReady(this.#world, settings);
    } else {
      this.#hydrateWorldIfReady(this.#world, settings);
      resizeAquariumWorld(this.#world, canonical.width, canonical.height);
      syncAquariumPopulation(this.#world, settings);
    }

    return this.#world;
  }

  updateViewportSize(viewportId: symbol, width: number, height: number): void {
    const safeW = Math.max(80, Math.round(width));
    const safeH = Math.max(60, Math.round(height));
    this.#viewports.set(viewportId, { width: safeW, height: safeH });
    if (this.#world === null) return;
    const canonical = this.#canonicalSize(safeW, safeH);
    resizeAquariumWorld(this.#world, canonical.width, canonical.height);
  }

  releaseViewport(viewportId: symbol): void {
    this.#viewports.delete(viewportId);
    if (this.#viewports.size === 0) {
      this.flush();
    }
  }

  syncSettings(settings: AquariumSettings): void {
    if (this.#world === null) return;
    syncAquariumPopulation(this.#world, settings);
  }

  step(nowMs: number, settings: AquariumSettings): boolean {
    if (this.#world === null) return false;
    const minIntervalMs = 1000 / settings.targetFps;
    if (this.#lastStepMs !== 0 && nowMs - this.#lastStepMs < minIntervalMs * 0.85) {
      return false;
    }

    const dtSec = this.#lastStepMs === 0 ? 0.016 : (nowMs - this.#lastStepMs) / 1000;
    this.#lastStepMs = nowMs;
    stepAquariumWorld(this.#world, dtSec, settings);

    if (nowMs - this.#lastSaveMs >= AQUARIUM_SAVE_INTERVAL_MS) {
      this.flush(nowMs);
    }
    return true;
  }

  dropPellet(viewX: number, viewY: number, viewWidth: number, viewHeight: number, count = 3): void {
    if (this.#world === null) return;
    const scaleX = this.#world.width / Math.max(1, viewWidth);
    const scaleY = this.#world.height / Math.max(1, viewHeight);
    dropPellet(this.#world, viewX * scaleX, viewY * scaleY, count);
    this.flush();
  }

  sprinklePellets(count = 6): void {
    if (this.#world === null) return;
    sprinklePellets(this.#world, count);
    this.flush();
  }

  getWorld(): AquariumWorld | null {
    return this.#world;
  }

  subscribeFeed(listener: AquariumFeedListener): () => void {
    if (this.#disposed) return () => {};
    this.#feedListeners.add(listener);
    return () => {
      this.#feedListeners.delete(listener);
    };
  }

  triggerFeed(sessionId?: string): void {
    if (this.#disposed) return;
    for (const listener of [...this.#feedListeners]) {
      listener(sessionId);
    }
  }

  /** Flush, detach storage, and drop listeners/world for plugin deactivation. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.flush();
    this.#storagePort = null;
    this.#world = null;
    this.#viewports.clear();
    this.#feedListeners.clear();
    this.#hydratedFromStorage = false;
    this.#lastStepMs = 0;
    this.#lastSaveMs = 0;
  }
}

export function createAquariumStore(options?: AquariumStoreOptions): AquariumStore {
  return new AquariumStore(options);
}

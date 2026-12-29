import { errorMessage } from '@dirijen/web-sdk';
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
  type AquariumWorldSnapshot,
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

export type AquariumSaveStatus =
  | { readonly state: 'idle' | 'saving' | 'saved' }
  | { readonly state: 'error'; readonly message: string };
export type AquariumSaveStatusListener = (status: AquariumSaveStatus) => void;

interface PendingAquariumSave {
  readonly port: AquariumStoragePort;
  readonly snapshot: AquariumWorldSnapshot;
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
  #saveStatusListeners = new Set<AquariumSaveStatusListener>();
  #saveStatus: AquariumSaveStatus = { state: 'idle' };
  #saveInFlight = false;
  #pendingSave: PendingAquariumSave | null = null;
  #lastPersistenceError: unknown | undefined;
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
    } catch (error) {
      // Keep the usable current world and surface the failed restore instead of ignoring it.
      this.#reportPersistenceError(
        error,
        'Aquarium saved state could not be restored; the current aquarium is still available.',
      );
    }
  }

  #reportPersistenceError(error: unknown, fallback: string): void {
    this.#lastPersistenceError = error;
    this.#setSaveStatus({
      state: 'error',
      message: errorMessage(error, fallback),
    });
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
      } catch (error) {
        this.#hydratedFromStorage = true;
        // Keep the usable current world and surface the failed restore instead of ignoring it.
        this.#reportPersistenceError(
          error,
          'Aquarium saved state could not be restored; the current aquarium is still available.',
        );
      }
    }
  }

  flush(nowMs = this.#now()): void {
    if (this.#world === null || this.#storagePort === null) return;
    const port = this.#storagePort;
    this.#lastSaveMs = nowMs;
    try {
      const snapshot = serializeAquariumSnapshot(this.#world, nowMs);
      this.#lastPersistenceError = undefined;
      // Coalesce bursts to the newest snapshot behind one in-flight write so
      // writes stay ordered and a full queue cannot accumulate under load.
      this.#pendingSave = { port, snapshot };
      this.#setSaveStatus({ state: 'saving' });
      this.#drainSaveQueue();
    } catch (error) {
      this.#reportPersistenceError(error, 'Aquarium changes could not be saved.');
    }
  }

  #setSaveStatus(status: AquariumSaveStatus): void {
    if (
      status.state === this.#saveStatus.state &&
      (status.state !== 'error' ||
        (this.#saveStatus.state === 'error' && status.message === this.#saveStatus.message))
    ) {
      return;
    }
    this.#saveStatus = status;
    for (const listener of [...this.#saveStatusListeners]) listener(status);
  }

  #drainSaveQueue(): void {
    if (this.#saveInFlight) return;
    const pending = this.#pendingSave;
    if (pending === null) {
      if (this.#lastPersistenceError === undefined && this.#saveStatus.state === 'saving') {
        this.#setSaveStatus({ state: 'saved' });
      }
      return;
    }

    this.#pendingSave = null;
    this.#saveInFlight = true;
    // A newly captured snapshot supersedes its predecessor's write failure,
    // but does not erase a later serialization failure from this same flush.
    this.#lastPersistenceError = undefined;
    let write: Promise<void> | void;
    try {
      write = pending.port.set(AQUARIUM_STORAGE_KEY, pending.snapshot);
    } catch (error) {
      this.#failSave(error);
      return;
    }
    if (write === undefined) {
      this.#finishSave();
      return;
    }
    // Handle rejected promises without an unhandled rejection or a poisoned
    // save chain. Synchronous ports have already completed above.
    void Promise.resolve(write).then(
      () => this.#finishSave(),
      (error: unknown) => this.#failSave(error),
    );
  }

  #finishSave(): void {
    this.#saveInFlight = false;
    if (this.#pendingSave !== null) {
      this.#drainSaveQueue();
      return;
    }
    if (this.#lastPersistenceError === undefined) this.#setSaveStatus({ state: 'saved' });
  }

  #failSave(error: unknown): void {
    this.#saveInFlight = false;
    this.#reportPersistenceError(error, 'Aquarium changes could not be saved.');
    // A newer captured snapshot supersedes a failed write, and the new drain
    // must remain usable when the storage outage was only transient.
    if (this.#pendingSave !== null) this.#drainSaveQueue();
  }

  getSaveStatus(): AquariumSaveStatus {
    return this.#saveStatus;
  }

  subscribeSaveStatus(listener: AquariumSaveStatusListener): () => void {
    if (!this.#disposed) this.#saveStatusListeners.add(listener);
    return () => {
      this.#saveStatusListeners.delete(listener);
    };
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
    if (!this.#disposed) this.#feedListeners.add(listener);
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
    this.#saveStatusListeners.clear();
    this.#hydratedFromStorage = false;
    this.#lastStepMs = 0;
    this.#lastSaveMs = 0;
  }
}

export function createAquariumStore(options?: AquariumStoreOptions): AquariumStore {
  return new AquariumStore(options);
}

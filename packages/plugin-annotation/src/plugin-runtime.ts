/**
 * Server- and client-safe runtime utilities shared by plugins that build on the
 * annotation toolkit: media-session state vocabulary, numeric clamping, idle
 * cleanup, and ref-counted shared registrations.
 */

/** Shared lifecycle vocabulary for plugin-owned media sessions (browser, Android mirror). */
export type PluginMediaState = 'stopped' | 'starting' | 'running' | 'error';

/** Minimal status contract implemented by every plugin media session snapshot. */
export interface PluginMediaStatus {
  readonly state: PluginMediaState;
  readonly error: string | null;
}

export const DEFAULT_PLUGIN_IDLE_MINUTES = 10;
export const MAX_PLUGIN_IDLE_MINUTES = 24 * 60;

export interface ClampNumberOptions {
  readonly integer?: boolean | undefined;
}

/** Clamp a trusted numeric setting after rejecting non-finite input with a fallback. */
export function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  options: ClampNumberOptions = {},
): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const clamped = Math.min(max, Math.max(min, numeric));
  return options.integer === true ? Math.round(clamped) : clamped;
}

/** Structural timer/scheduler surface required by {@link IdleController}. */
export interface IdleScheduledTask {
  cancel(): void;
  unref?(): void;
}

export interface IdleScheduler {
  setTimeout(
    callback: () => void,
    delayMs: number,
    options?: { readonly unref?: boolean },
  ): IdleScheduledTask;
}

export interface IdleControllerOptions {
  readonly scheduler: IdleScheduler;
  readonly onIdle: () => unknown;
  readonly idleMinutes?: number | undefined;
}

/**
 * Re-arms a single idle-timeout timer on session activity. `0` disables idle
 * stopping; clearing/disposing always cancels any pending host timer.
 */
export class IdleController {
  readonly #scheduler: IdleScheduler;
  readonly #onIdle: () => unknown;
  #idleMinutes = 0;
  #timer: IdleScheduledTask | null = null;

  constructor(options: IdleControllerOptions) {
    this.#scheduler = options.scheduler;
    this.#onIdle = options.onIdle;
    this.configure(options.idleMinutes ?? 0);
  }

  configure(idleMinutes: number): void {
    const minutes = Number.isFinite(idleMinutes) ? Math.max(0, idleMinutes) : 0;
    this.#idleMinutes = minutes;
    if (minutes <= 0) this.clear();
  }

  touch(): void {
    this.clear();
    if (this.#idleMinutes <= 0) return;
    this.#timer = this.#scheduler.setTimeout(
      () => {
        this.#timer = null;
        void this.#onIdle();
      },
      this.#idleMinutes * 60_000,
      { unref: true },
    );
  }

  clear(): void {
    if (this.#timer === null) return;
    this.#timer.cancel();
    this.#timer = null;
  }

  dispose(): void {
    this.clear();
  }

  get active(): boolean {
    return this.#timer !== null;
  }

  get delayMs(): number {
    return this.#idleMinutes * 60_000;
  }
}

interface RefEntry {
  readonly key: unknown;
  active: boolean;
}

interface RefOwner {
  readonly entry: RefEntry;
  readonly dispose: () => void;
}

interface SharedRegistrationState {
  readonly entries: RefEntry[];
  owner: RefOwner | null;
}

const SHARED_REGISTRATIONS_KEY = Symbol.for('dirijen.plugin-annotation.ref-counted-registrations');

function sharedRegistrationMap(): Map<string, SharedRegistrationState> {
  const existing: unknown = Reflect.get(globalThis, SHARED_REGISTRATIONS_KEY);
  if (existing instanceof Map) {
    return existing as Map<string, SharedRegistrationState>;
  }
  const created = new Map<string, SharedRegistrationState>();
  Reflect.set(globalThis, SHARED_REGISTRATIONS_KEY, created);
  return created;
}

function sharedRegistrationState(namespace: string): SharedRegistrationState {
  const states = sharedRegistrationMap();
  let state = states.get(namespace);
  if (state === undefined) {
    state = { entries: [], owner: null };
    states.set(namespace, state);
  }
  return state;
}

export interface RefCountedRegistrationOptions {
  /**
   * Host-realm bridge key used when independent plugin bundles each include a
   * copy of this module and must share one registration slot.
   */
  readonly sharedKey?: string | undefined;
}

/**
 * Create a ref-counted registrar over a shared global slot. The first active
 * caller activates the underlying registration; later callers share it. When
 * the owner releases while others remain, ownership migrates to another active
 * caller so each plugin lifecycle can dispose independently without dropping
 * the shared contribution.
 */
export function createRefCountedRegistration<TKey>(
  activate: (key: TKey) => () => void,
  options: RefCountedRegistrationOptions = {},
): (key: TKey) => () => void {
  const state: SharedRegistrationState =
    options.sharedKey === undefined
      ? { entries: [], owner: null }
      : sharedRegistrationState(options.sharedKey);
  const entries = state.entries;

  const acquire = (entry: RefEntry): RefOwner => ({
    entry,
    dispose: activate(entry.key as TKey),
  });
  const setOwner = (owner: RefOwner | null): void => {
    state.owner = owner;
  };

  return (key: TKey): (() => void) => {
    const entry: RefEntry = { key, active: true };
    entries.push(entry);
    if (state.owner === null) {
      try {
        setOwner(acquire(entry));
      } catch (error) {
        entry.active = false;
        const index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
        throw error;
      }
    }

    let released = false;
    return () => {
      if (released || !entry.active) return;
      released = true;
      entry.active = false;
      const index = entries.indexOf(entry);
      if (index >= 0) entries.splice(index, 1);
      if (state.owner?.entry !== entry) return;

      const previous = state.owner;
      let migrated: RefOwner | null = null;
      for (let candidateIndex = entries.length - 1; candidateIndex >= 0; candidateIndex -= 1) {
        const candidate = entries[candidateIndex];
        if (candidate === undefined || !candidate.active) continue;
        try {
          migrated = acquire(candidate);
          break;
        } catch {
          // Try another active caller; the slot is released below if none can own it.
        }
      }
      setOwner(migrated);
      try {
        previous.dispose();
      } catch {
        // Best-effort cleanup; a failing disposer must not strand the release.
      }
    };
  };
}

/** Canonical plugin API path helper shared with the SDK and host wire. */
export { pluginApiBase } from '@dirijen/web-sdk/plugins';

/**
 * Key-value persistence adapter shared by client preferences and local caches.
 *
 * Keeps direct `window.localStorage` calls isolated in one pluggable boundary
 * so tests and alternative hosts can substitute an in-memory or remote store.
 */

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const fallbackMemory = new Map<string, string>();

const MEMORY_STORAGE: KeyValueStorage = {
  getItem: (key) => fallbackMemory.get(key) ?? null,
  setItem: (key, value) => {
    fallbackMemory.set(key, value);
  },
  removeItem: (key) => {
    fallbackMemory.delete(key);
  },
};

export function createMemoryStorage(): KeyValueStorage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

/** `localStorage` when available in the browser, else an inert in-memory store. */
export function createBrowserStorage(): KeyValueStorage {
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      return window.localStorage;
    }
  } catch {
    // Private browsing or blocked storage falls back to in-memory storage.
  }
  return MEMORY_STORAGE;
}

export function readStorageItem(storage: KeyValueStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageItem(storage: KeyValueStorage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Quota or permission errors leave runtime state working non-persistently.
  }
}

export function removeStorageItem(storage: KeyValueStorage, key: string): void {
  try {
    storage.removeItem?.(key);
  } catch {
    // Best-effort cleanup only.
  }
}

/**
 * Validates a parsed storage value into a typed value, or throws when the
 * shape is wrong. Callers without a decoder receive raw `unknown` JSON.
 */
export type JsonStorageDecoder<T> = (value: unknown) => T;

export function readJsonStorage(storage: KeyValueStorage, key: string): unknown | null;
export function readJsonStorage<T>(
  storage: KeyValueStorage,
  key: string,
  decode: JsonStorageDecoder<T>,
): T | null;
export function readJsonStorage<T>(
  storage: KeyValueStorage,
  key: string,
  decode?: JsonStorageDecoder<T>,
): unknown | null {
  const raw = readStorageItem(storage, key);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return decode === undefined ? parsed : decode(parsed);
  } catch {
    return null;
  }
}

export function writeJsonStorage(storage: KeyValueStorage, key: string, value: unknown): void {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Best-effort persistence only.
  }
}

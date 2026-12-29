/**
 * Storage ports and adapters for the offline cache: an in-memory implementation
 * for tests/fallback and an IndexedDB implementation where available.
 */

import { STORAGE_KEYS } from '../storage-keys.ts';

export interface KeyValueStoragePort {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keysWithPrefix(prefix: string): Promise<readonly string[]>;
}

const storageKeyQueues = new WeakMap<KeyValueStoragePort, Map<string, Promise<void>>>();

/**
 * Serialize short read/modify/write sections shared by cache instances using
 * the same adapter. Queue entries remove themselves after settling; no new
 * storage capability or persistence format is required.
 */
export function serializeStorageKey<T>(
  storage: KeyValueStoragePort,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  let queues = storageKeyQueues.get(storage);
  if (queues === undefined) {
    queues = new Map<string, Promise<void>>();
    storageKeyQueues.set(storage, queues);
  }
  const previous = queues.get(key) ?? Promise.resolve();
  const result = previous.then(operation, operation);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues?.get(key) !== settled) return;
    queues.delete(key);
    if (queues.size === 0) storageKeyQueues.delete(storage);
  });
  return result;
}

/** In-memory adapter: the fallback when IndexedDB is unavailable. */
export class MemoryStorageAdapter implements KeyValueStoragePort {
  readonly #map = new Map<string, string>();

  get(key: string): Promise<string | undefined> {
    return Promise.resolve(this.#map.get(key));
  }

  set(key: string, value: string): Promise<void> {
    this.#map.set(key, value);
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.#map.delete(key);
    return Promise.resolve();
  }

  keysWithPrefix(prefix: string): Promise<readonly string[]> {
    return Promise.resolve([...this.#map.keys()].filter((key) => key.startsWith(prefix)));
  }
}

const DB_NAME = STORAGE_KEYS.offlineDb;
const STORE_NAME = 'entries';

interface IdbRequest<T> {
  readonly result: T;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
}

interface IdbCursor {
  readonly key: string;
  continue(): void;
}

interface IdbObjectStore {
  get(key: string): IdbRequest<string | undefined>;
  put(value: string, key: string): IdbRequest<unknown>;
  delete(key: string): IdbRequest<unknown>;
  openCursor(): IdbRequest<IdbCursor | null>;
}

interface IdbDatabase {
  transaction(store: string, mode: string): { objectStore(name: string): IdbObjectStore };
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string): unknown;
  onerror: (() => void) | null;
  onversionchange: (() => void) | null;
}

interface IdbFactory {
  open(name: string, version: number): IdbRequest<IdbDatabase> & { onupgradeneeded: (() => void) | null };
}

function idbFactory(): IdbFactory | null {
  const candidate = (globalThis as { indexedDB?: IdbFactory }).indexedDB;
  return candidate !== undefined && typeof candidate.open === 'function' ? candidate : null;
}

function requestToPromise<T>(request: IdbRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('indexedDB request failed'));
  });
}

/**
 * IndexedDB adapter. Opens lazily on first use; any failure surfaces to the
 * caller, which treats the cache as a miss (see {@link OfflineCache}).
 */
export class IndexedDbStorageAdapter implements KeyValueStoragePort {
  readonly #factory: IdbFactory;
  #dbPromise: Promise<IdbDatabase> | null = null;

  constructor(factory: IdbFactory) {
    this.#factory = factory;
  }

  #db(): Promise<IdbDatabase> {
    if (this.#dbPromise === null) {
      this.#dbPromise = (async () => {
        const request = this.#factory.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
        };
        const db = await requestToPromise(request);
        db.onversionchange = () => {
          this.#dbPromise = null;
        };
        return db;
      })();
    }
    return this.#dbPromise;
  }

  async #store(mode: string): Promise<IdbObjectStore> {
    const db = await this.#db();
    return db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
  }

  async get(key: string): Promise<string | undefined> {
    const store = await this.#store('readonly');
    return requestToPromise(store.get(key));
  }

  async set(key: string, value: string): Promise<void> {
    const store = await this.#store('readwrite');
    await requestToPromise(store.put(value, key));
  }

  async delete(key: string): Promise<void> {
    const store = await this.#store('readwrite');
    await requestToPromise(store.delete(key));
  }

  async keysWithPrefix(prefix: string): Promise<readonly string[]> {
    const store = await this.#store('readonly');
    return new Promise<readonly string[]>((resolve, reject) => {
      const keys: string[] = [];
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor === null) {
          resolve(keys);
          return;
        }
        if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) keys.push(cursor.key);
        cursor.continue();
      };
      request.onerror = () => reject(new Error('indexedDB cursor failed'));
    });
  }
}

/** Preferred storage: IndexedDB when present, memory otherwise. */
export function createOfflineCacheStorage(): KeyValueStoragePort {
  const factory = idbFactory();
  return factory === null ? new MemoryStorageAdapter() : new IndexedDbStorageAdapter(factory);
}

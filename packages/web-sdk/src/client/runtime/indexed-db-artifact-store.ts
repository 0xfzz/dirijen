/**
 * Browser `IndexedDB` adapter for `PendingArtifactStore`.
 *
 * Keeps queued plugin artifacts (such as annotated screenshots) alive across
 * full browser refreshes (`Ctrl+Shift+R`) behind the narrow store port. When
 * `indexedDB` is unavailable or blocked (SSR, tests, private browsing), every
 * operation degrades cleanly to a harmless no-op so callers fall back to RAM.
 */
import type {
  PendingArtifactStore,
  PersistedComposerArtifactRecord,
} from '../plugins/composer-attachments-core.ts';

export const DEFAULT_ARTIFACT_STORE_DB_NAME = 'dirijen-pending-artifacts';
const STORE_NAME = 'artifacts';
const DB_VERSION = 1;

function openDatabase(dbName: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(dbName, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function isPersistedRecord(value: unknown): value is PersistedComposerArtifactRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<PersistedComposerArtifactRecord>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.createdAt === 'number' &&
    Number.isFinite(candidate.createdAt) &&
    typeof candidate.fileName === 'string' &&
    typeof Blob !== 'undefined' &&
    candidate.blob instanceof Blob
  );
}

export function createIndexedDbArtifactStore(
  dbName: string = DEFAULT_ARTIFACT_STORE_DB_NAME,
): PendingArtifactStore {
  let dbPromise: Promise<IDBDatabase | null> | null = null;
  const getDb = (): Promise<IDBDatabase | null> => {
    dbPromise ??= openDatabase(dbName);
    return dbPromise;
  };

  const runTransaction = <T>(
    mode: IDBTransactionMode,
    execute: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T | undefined> =>
    getDb().then((db) => {
      if (db === null) return undefined;
      return new Promise<T | undefined>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, mode);
          const store = tx.objectStore(STORE_NAME);
          const request = execute(store);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
    });

  return {
    async loadAll() {
      const raw = await runTransaction<unknown[]>('readonly', (store) => store.getAll());
      if (!Array.isArray(raw)) return [];
      return raw.filter(isPersistedRecord);
    },
    async put(record) {
      await runTransaction('readwrite', (store) => store.put(record));
    },
    async remove(id) {
      await runTransaction('readwrite', (store) => store.delete(id));
    },
    async clear() {
      await runTransaction('readwrite', (store) => store.clear());
    },
  };
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MemoryStorageAdapter,
  OFFLINE_CACHE_SCHEMA_VERSION,
  OfflineCache,
} from '../src/client/lib/offline-cache.ts';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function envelope(scope: string, savedAt: number, data: unknown): string {
  return JSON.stringify({ v: OFFLINE_CACHE_SCHEMA_VERSION, scope, savedAt, data });
}

class ControlledStorage extends MemoryStorageAdapter {
  readonly writeStarted = deferred<void>();
  readonly releaseWrite = deferred<void>();
  readonly storageKey: string;
  failListing = false;
  replaceOnRead: string | null = null;
  readonly deleted: string[] = [];
  #gateNextWrite = true;

  constructor(scope = 'session-synthetic') {
    super();
    this.storageKey = `${scope}:boot`;
  }

  override async set(key: string, value: string): Promise<void> {
    if (key === this.storageKey && this.#gateNextWrite) {
      this.#gateNextWrite = false;
      this.writeStarted.resolve();
      await this.releaseWrite.promise;
    }
    await super.set(key, value);
  }

  override async get(key: string): Promise<string | undefined> {
    if (key === this.storageKey && this.replaceOnRead !== null) {
      const replacement = this.replaceOnRead;
      this.replaceOnRead = null;
      await super.set(key, replacement);
    }
    return super.get(key);
  }

  override async delete(key: string): Promise<void> {
    this.deleted.push(key);
    await super.delete(key);
  }

  override async keysWithPrefix(prefix: string): Promise<readonly string[]> {
    if (this.failListing) {
      this.failListing = false;
      throw new Error('synthetic IndexedDB listing failure');
    }
    return super.keysWithPrefix(prefix);
  }
}

test('a cross-instance epoch tombstone removes the exact abandoned in-flight write', async () => {
  const storage = new ControlledStorage();
  const writer = new OfflineCache(storage, { scope: 'session-synthetic', timeoutMs: 0 });
  const clearer = new OfflineCache(storage, { scope: 'session-synthetic', timeoutMs: 0 });
  await clearer.get('boot');
  const pending = writer.set('boot', { owner: 'old-generation' });
  await storage.writeStarted.promise;

  storage.failListing = true;
  await clearer.clear();
  storage.releaseWrite.resolve();
  assert.equal(await pending, false, 'the stale writer never reports success');
  assert.equal(
    await storage.get('session-synthetic:boot'),
    undefined,
    'old-scope bytes do not survive the completed stale write',
  );
  assert.equal(await writer.get('boot'), undefined);
  assert.equal(await clearer.get('boot'), undefined);
  assert.deepEqual(
    storage.deleted.filter((key) => key === 'session-synthetic:boot'),
    ['session-synthetic:boot'],
  );
});

test('stale-write cleanup preserves a different newer value observed under the exact old key', async () => {
  const scope = 'session-synthetic-preserve';
  const storage = new ControlledStorage(scope);
  const writer = new OfflineCache(storage, { scope, timeoutMs: 0 });
  const clearer = new OfflineCache(storage, { scope, timeoutMs: 0 });
  await clearer.get('boot');
  const pending = writer.set('boot', { owner: 'old-generation' });
  await storage.writeStarted.promise;
  storage.failListing = true;
  await clearer.clear();

  storage.replaceOnRead = envelope(scope, Date.now() + 1000, { owner: 'newer-old-scope-writer' });
  storage.releaseWrite.resolve();
  assert.equal(await pending, false);
  const persisted = await storage.get(storage.storageKey);
  assert.notEqual(persisted, undefined);
  assert.deepEqual(JSON.parse(persisted ?? '{}').data, { owner: 'newer-old-scope-writer' });
  assert.equal(
    storage.deleted.includes(storage.storageKey),
    false,
    'cleanup does not delete a value that no longer matches the abandoned write',
  );
});

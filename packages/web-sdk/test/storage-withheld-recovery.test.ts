import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPluginStorageAccess } from '../src/client/plugins/storage.ts';
import { createMemoryStorage } from '../src/client/runtime/storage.ts';

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test('a withheld write leaves no in-flight marker that can block regranting', async () => {
  let allowed = false;
  let reads = 0;
  const storage = createPluginStorageAccess({
    pluginId: 'withheld-probe',
    allowedRemote: () => allowed,
    client: {
      async kvGet(_id, opts = {}) {
        reads += 1;
        return { scope: opts.scope ?? 'global', key: opts.key ?? '', value: 'fresh-remote-value' };
      },
      kvSet: async () => {
        throw new Error('a denied write must never reach the adapter');
      },
      kvDelete: async () => ({ deleted: true }),
    },
    localStorage: createMemoryStorage(),
    registerDisposer() {},
  });

  await storage.set('same-key', 'ignored', 'global');
  assert.equal(storage.isLoaded('same-key', 'global'), false);
  allowed = true;
  const value = await Promise.race([
    storage.get('same-key', 'global'),
    new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('withheld task did not settle')), 250);
      timer.unref();
    }),
  ]);
  assert.equal(value, 'fresh-remote-value');
  assert.equal(reads, 1);
});

test('a revoked read cannot release or overwrite its regrant replacement', async () => {
  let allowed = true;
  let reads = 0;
  const staleResponse = deferred<{ scope: 'global'; key: string; value: string }>();
  const freshResponse = deferred<{ scope: 'global'; key: string; value: string }>();
  const staleStarted = deferred<void>();
  const freshStarted = deferred<void>();
  const storage = createPluginStorageAccess({
    pluginId: 'withheld-stale-read-probe',
    allowedRemote: () => allowed,
    client: {
      async kvGet(_id) {
        reads += 1;
        const started = reads === 1 ? staleStarted : freshStarted;
        const response = reads === 1 ? staleResponse : freshResponse;
        started.resolve();
        return await response.promise;
      },
      kvSet: async () => {
        throw new Error('read-only probe received an unexpected write');
      },
      kvDelete: async () => {
        throw new Error('read-only probe received an unexpected delete');
      },
    },
    localStorage: createMemoryStorage(),
    registerDisposer() {},
  });

  const stale = storage.load('shared-key', 'global');
  await staleStarted.promise;
  assert.equal(reads, 1);
  allowed = false;
  assert.equal(storage.getSync('shared-key', 'global'), undefined);
  allowed = true;
  const fresh = storage.load('shared-key', 'global');
  await freshStarted.promise;
  assert.equal(reads, 2);

  staleResponse.resolve({ scope: 'global', key: 'shared-key', value: 'stale' });
  assert.equal(await stale, 'stale');
  assert.equal(storage.isLoaded('shared-key', 'global'), false);
  const joinedFresh = storage.load('shared-key', 'global');
  assert.equal(reads, 2, 'stale cleanup must retain the regrant in-flight marker');

  freshResponse.resolve({ scope: 'global', key: 'shared-key', value: 'fresh' });
  assert.deepEqual(await Promise.all([fresh, joinedFresh]), ['fresh', 'fresh']);
  assert.equal(storage.getSync('shared-key', 'global'), 'fresh');
  assert.equal(storage.isLoaded('shared-key', 'global'), true);
});

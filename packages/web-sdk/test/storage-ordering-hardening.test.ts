import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginKvPort } from '../src/client/api/plugins.ts';
import { createPluginStorageAccess } from '../src/client/plugins/storage.ts';
import { createMemoryStorage } from '../src/client/runtime/storage.ts';
import { WireError } from '../src/client/runtime/wire-error.ts';
import type { PluginKvScopeKey } from '../src/contracts/plugins.ts';

function deferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function rejectionOf(operation: () => Promise<unknown>): Promise<unknown> {
  try {
    await operation();
  } catch (error) {
    return error;
  }
  assert.fail('expected operation to reject');
}

function inertPort(overrides: Partial<PluginKvPort> = {}): PluginKvPort {
  return {
    kvGet: async (_id, opts = {}) => ({
      scope: opts.scope ?? 'global',
      key: opts.key ?? '',
      value: 'remote',
    }),
    kvSet: async (_id, body) => ({ scope: body.scope ?? 'global', key: body.key, value: body.value }),
    kvDelete: async () => ({ deleted: true }),
    ...overrides,
  };
}

function storageWith(port: PluginKvPort | undefined, allowedRemote: () => boolean = () => true) {
  return createPluginStorageAccess({
    pluginId: 'storage-ordering',
    allowedRemote,
    ...(port === undefined ? {} : { plugins: port }),
    localStorage: createMemoryStorage(),
    registerDisposer: () => {},
  });
}

test('R11 stale reads and failed older writes cannot overwrite newer committed state', async () => {
  const oldRead = deferred<{
    readonly scope: PluginKvScopeKey;
    readonly key: string;
    readonly value: string;
  }>();
  const readStarted = deferred();
  let getCalls = 0;
  const readStorage = storageWith(
    inertPort({
      kvGet: async (_id, _opts = {}) => {
        getCalls += 1;
        readStarted.resolve();
        return await oldRead.promise;
      },
    }),
  );
  const loading = readStorage.load('shared', 'global');
  await readStarted.promise;
  await readStorage.set('shared', 'new', 'global');
  oldRead.resolve({ scope: 'global', key: 'shared', value: 'old' });
  assert.equal(await loading, 'old');
  assert.equal(readStorage.getSync('shared', 'global'), 'new');
  assert.equal(await readStorage.get('shared', 'global'), 'new');
  assert.equal(getCalls, 1);

  const oldWrite = deferred<{
    readonly scope: PluginKvScopeKey;
    readonly key: string;
    readonly value: string;
  }>();
  const writeStarted = deferred();
  const writeStorage = storageWith(
    inertPort({
      kvSet: async (_id, body) => {
        if (body.value === 'old') {
          writeStarted.resolve();
          return await oldWrite.promise;
        }
        return { scope: body.scope ?? 'global', key: body.key, value: body.value };
      },
    }),
  );
  const earlier = writeStorage.set('shared', 'old', 'global');
  await writeStarted.promise;
  const later = writeStorage.set('shared', 'newer', 'global');
  oldWrite.reject(new Error('older write failed'));
  await assert.rejects(earlier, /older write failed/);
  await later;
  assert.equal(writeStorage.getSync('shared', 'global'), 'newer');
  assert.equal(await writeStorage.get('shared', 'global'), 'newer');
});

test('R11 revocation clears fallback-ready state, stops writes, and regrants through a fresh remote read', async () => {
  let allowed = true;
  let version = 0;
  let gets = 0;
  let puts = 0;
  let deletes = 0;
  const storage = storageWith(
    inertPort({
      kvGet: async (_id, opts = {}) => {
        gets += 1;
        return { scope: opts.scope ?? 'global', key: opts.key ?? '', value: `remote-${version}` };
      },
      kvSet: async (_id, body) => {
        puts += 1;
        version += 1;
        return { scope: body.scope ?? 'global', key: body.key, value: body.value };
      },
      kvDelete: async () => {
        deletes += 1;
        return { deleted: true };
      },
    }),
    () => allowed,
  );
  assert.equal(await storage.get('scoped', 'global'), 'remote-0');
  assert.equal(gets, 1);

  allowed = false;
  version += 1;
  assert.equal(storage.getSync('scoped', 'global'), undefined);
  assert.equal(await storage.get('scoped', 'global'), undefined);
  for (const operation of [
    () => storage.set('scoped', 'fallback', 'global'),
    () => storage.delete('scoped', 'global'),
  ]) {
    await operation();
    assert.equal(storage.getSync('scoped', 'global'), undefined);
    assert.equal(storage.isLoaded('scoped', 'global'), false);
  }
  assert.deepEqual([gets, puts, deletes], [1, 0, 0]);

  allowed = true;
  assert.equal(await storage.get('scoped', 'global'), 'remote-1');
  assert.deepEqual([gets, puts, deletes], [2, 0, 0]);
});

for (const status of [401, 403]) {
  test(`R11 explicit ${status} denial latches the grant epoch and bounds identical-key retries`, async () => {
    let allowed = true;
    let attempts = 0;
    let writes = 0;
    const storage = storageWith(
      inertPort({
        kvGet: async () => {
          attempts += 1;
          throw new WireError(status, 'AUTH_DENIED', 'remote access denied');
        },
        kvSet: async () => {
          writes += 1;
          throw new WireError(status, 'AUTH_DENIED', 'remote access denied');
        },
        kvDelete: async () => {
          writes += 1;
          throw new WireError(status, 'AUTH_DENIED', 'remote access denied');
        },
      }),
      () => allowed,
    );

    for (let index = 0; index < 3; index += 1) {
      const error = await rejectionOf(() => storage.get('denied', 'global'));
      assert.equal(error instanceof WireError, true);
      assert.equal((error as WireError).status, status);
    }
    assert.equal(
      (await rejectionOf(() => storage.set('denied', 'not-persisted', 'global'))) instanceof WireError,
      true,
    );
    assert.equal((await rejectionOf(() => storage.delete('denied', 'global'))) instanceof WireError, true);
    assert.equal(storage.getSync('denied', 'global'), undefined);
    assert.equal(storage.isLoaded('denied', 'global'), false);
    assert.deepEqual([attempts, writes], [1, 0]);

    // A host regrant is accepted only after an observable revoked interval.
    allowed = false;
    assert.equal(storage.getSync('denied', 'global'), undefined);
    allowed = true;
    const regrantError = await rejectionOf(() => storage.get('denied', 'global'));
    assert.equal((regrantError as WireError).status, status);
    assert.deepEqual([attempts, writes], [2, 0]);
  });
}

test('R11 transient reads preserve retry behavior instead of poisoning the grant epoch', async () => {
  let attempts = 0;
  const storage = storageWith(
    inertPort({
      kvGet: async (_id, opts = {}) => {
        attempts += 1;
        if (attempts < 3) throw new Error('temporary network failure');
        return { scope: opts.scope ?? 'global', key: opts.key ?? '', value: 'recovered' };
      },
    }),
  );
  assert.equal(await storage.load('retry', 'global'), undefined);
  assert.equal(await storage.get('retry', 'global'), undefined);
  assert.equal(storage.isLoaded('retry', 'global'), false);
  assert.equal(await storage.get('retry', 'global'), 'recovered');
  assert.equal(attempts, 3);
});

test('R18 malformed critical storage adapter responses reject rather than becoming missing keys', async () => {
  const storage = storageWith(
    inertPort({
      kvGet: async (_id, opts = {}) => ({
        scope: opts.scope ?? 'global',
        key: 42 as never,
        value: 'untrusted-response',
      }),
    }),
  );
  await assert.rejects(storage.load('requested-key', 'global'), (error: unknown) => {
    assert.equal((error as { status?: unknown }).status, 502);
    assert.equal((error as { code?: unknown }).code, 'ADAPTER_INVALID');
    return true;
  });
  assert.equal(storage.isLoaded('requested-key', 'global'), false);
  assert.equal(storage.getSync('requested-key', 'global'), undefined);
});

test('R18 observer failures are isolated from adapter persistence and sibling notifications', async () => {
  const observerErrors: unknown[] = [];
  let writes = 0;
  let notified = 0;
  const port = inertPort({
    kvSet: async (_id, body) => {
      writes += 1;
      return { scope: body.scope ?? 'global', key: body.key, value: body.value };
    },
  });
  const storage = createPluginStorageAccess({
    pluginId: 'storage-ordering',
    allowedRemote: () => true,
    plugins: port,
    localStorage: createMemoryStorage(),
    registerDisposer: () => {},
    onListenerError: (error) => observerErrors.push(error),
  });
  storage.subscribe('observed', 'global', () => {
    throw new Error('observer failed');
  });
  storage.subscribe('observed', 'global', () => {
    notified += 1;
  });
  await storage.set('observed', 'persisted', 'global');
  assert.equal(storage.getSync('observed', 'global'), 'persisted');
  assert.deepEqual([writes, notified, observerErrors.length], [1, 1, 1]);
  assert.match(String(observerErrors[0]), /observer failed/);
});

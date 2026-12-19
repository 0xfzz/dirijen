/**
 * Control-plane Effect boundary tests: typed failures vs defects, and
 * Layer-swappable harness services.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Dirijen } from '@dirijen/protocol';
import { HttpError } from '@dirijen/web-sdk/server';
import { Effect } from 'effect';
import { runEffectHttp } from '../src/server/effect-bridge.ts';
import { createAdapterHarnessManager } from '../src/server/harnesses/manager.ts';
import { createHarnessControlLayer } from '../src/server/harnesses/services.ts';
import type { HarnessStoragePort } from '../src/server/harnesses/storage.ts';
import type { HarnessLifecycleStore, HarnessStateRecord } from '../src/server/harnesses/store.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';

const fakeStorage: HarnessStoragePort = {
  targetFor: () => null,
  exists: async () => false,
  installDirectory: async () => {},
  installModule: async () => {},
  uninstall: async () => false,
};

test('runEffectHttp maps unexpected defects to 500 and logs the full Cause', async () => {
  const log = new LogBuffer();
  await assert.rejects(
    runEffectHttp(Effect.die(new TypeError('defect boom')), {
      mapError: () => new HttpError(400, 'INVALID_BODY', 'should not be used'),
      logBuffer: log,
      label: 'defect probe',
    }),
    (error: unknown) => error instanceof HttpError && error.status === 500 && error.code === 'INTERNAL_ERROR',
  );
  const entries = log.list();
  const defect = entries.find((entry) => entry.message.includes('unexpected defect in defect probe'));
  assert.ok(defect, 'defect was logged');
  assert.match(String(defect.data?.['cause']), /TypeError: defect boom/);
});

test('harness manager resolves its ports from an injected Layer', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-harness-layer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let allCalls = 0;
  const store: HarnessLifecycleStore = {
    load: () => undefined,
    all: () => {
      allCalls += 1;
      return [];
    },
    save: () => {},
    remove: () => {},
  };
  const manager = await createAdapterHarnessManager({
    sources: [],
    cwd: dir,
    noDefaultAdapters: true,
    services: createHarnessControlLayer({
      store,
      storage: fakeStorage,
      adapters: {} as unknown as Dirijen['adapters'],
    }),
  });
  await manager.start();
  assert.equal(allCalls, 1);
  assert.deepEqual(await manager.list(), []);
  await manager.dispose();
});

test('a harness load defect propagates instead of being persisted as a load error', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-harness-defect-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    join(dir, 'poison.mjs'),
    `export function createAdapter() {
      return {
        run: async function* () {},
        get id() { throw new TypeError('defect-id'); },
        name: 'Poison',
      };
    }\n`,
  );
  const saved: HarnessStateRecord[] = [];
  const store: HarnessLifecycleStore = {
    load: () => undefined,
    all: () => [],
    save: (record) => {
      saved.push(record);
    },
    remove: () => {},
  };
  const manager = await createAdapterHarnessManager({
    sources: [{ type: 'workspace', dir }],
    cwd: dir,
    noDefaultAdapters: true,
    services: createHarnessControlLayer({
      store,
      storage: fakeStorage,
      adapters: {} as unknown as Dirijen['adapters'],
    }),
  });
  try {
    await assert.rejects(() => manager.start(), /defect-id/);
    assert.deepEqual(saved, [], 'a defect is not persisted as a harness load failure');
  } finally {
    await manager.dispose();
  }
});

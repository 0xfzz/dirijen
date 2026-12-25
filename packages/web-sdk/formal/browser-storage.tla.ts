/**
 * DIRECT — exercises `packages/web-sdk/src/client/runtime/storage.ts`
 * (`createBrowserStorage` fallback isolation, `createMemoryStorage`,
 * `writeStorageItem`/`readStorageItem`).
 *
 * State: run flag, observed values for two independent fallback stores.
 * Bounds: one scenario evaluated once (two `createBrowserStorage()` calls with
 * distinct keys/values; TLA-ts's Node realm has no `window`, taking the
 * fallback path).
 * Properties: each `createBrowserStorage()` fallback is a fresh memory store;
 * writes through one never appear in another.
 * Exclusions: real browser `window.localStorage` selection (covered by unit
 * tests), quota/permission exceptions, JSON decoding.
 * @covers packages/web-sdk/src/client/runtime/storage.ts
 */
import { createBrowserStorage, readStorageItem, writeStorageItem } from '../src/client/runtime/storage.ts';

let ran = false;
let isolationHolds = true;
let firstValue = '';

export const browserStorageFallbacksAreIsolated = () => {
  if (ran) return;
  ran = true;
  const first = createBrowserStorage();
  const second = createBrowserStorage();
  writeStorageItem(first, 'shared-key', 'first');
  writeStorageItem(second, 'shared-key', 'second');
  firstValue = readStorageItem(first, 'shared-key') ?? '';
  const secondValue = readStorageItem(second, 'shared-key') ?? '';
  writeStorageItem(second, 'only-second', 'x');
  const leaked = readStorageItem(first, 'only-second');
  isolationHolds = firstValue === 'first' && secondValue === 'second' && leaked === null;
};

export const browserStorageIsolationHolds = () => !ran || isolationHolds;
export const browserStorageFallbackReadable = () => !ran || firstValue === 'first';

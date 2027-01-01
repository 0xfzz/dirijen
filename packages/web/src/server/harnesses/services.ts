/**
 * Effect `Context.Service` tags for harness control-plane dependencies.
 *
 * Leaf module enabling Layer-swappable fakes in tests without creating import
 * cycles across `manager.ts`, `loader.ts`, and `store.ts`.
 */

import type { Dirijen } from '@dirijen/protocol';
import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';
import type { HarnessStoragePort } from './storage.ts';
import type { HarnessLifecycleStore } from './store.ts';

export class HarnessStoreService extends Context.Service<HarnessStoreService, HarnessLifecycleStore>()(
  '@dirijen/web/HarnessStoreService',
) {}

export class HarnessStorageService extends Context.Service<HarnessStorageService, HarnessStoragePort>()(
  '@dirijen/web/HarnessStorageService',
) {}

export class AdapterRegistryService extends Context.Service<AdapterRegistryService, Dirijen['adapters']>()(
  '@dirijen/web/AdapterRegistryService',
) {}

export type HarnessControlServices = HarnessStoreService | HarnessStorageService | AdapterRegistryService;

export interface HarnessControlLayerInput {
  readonly store: HarnessLifecycleStore;
  readonly storage: HarnessStoragePort;
  readonly adapters: Dirijen['adapters'];
}

/** Build the single Layer that supplies every harness control-plane port. */
export function createHarnessControlLayer(
  input: HarnessControlLayerInput,
): Layer.Layer<HarnessControlServices> {
  return Layer.mergeAll(
    Layer.succeed(HarnessStoreService, input.store),
    Layer.succeed(HarnessStorageService, input.storage),
    Layer.succeed(AdapterRegistryService, input.adapters),
  );
}

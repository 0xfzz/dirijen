/**
 * Pure binding policies for the React plugin context (`react-context.ts`).
 *
 * Windowing, context providers, and `useSyncExternalStore` wiring stay in the
 * hook module; the decisions about wrapping, context-required errors, snapshot
 * selection caching, storage decode/update fallback, extension-context
 * detection, and scope merging live here for framework-free testing/modeling.
 */
import type { ClientPluginSdk } from './context.ts';
import { mergeScopes, type ScopeSnapshot } from './scope-tree.ts';

export const PLUGIN_CONTEXT_ERROR = 'usePluginContext must be used inside <PluginProvider>';

/** Prefer the ambient provider runtime; fall back to the legacy default during migration. */
export function resolveClientRuntime<TRuntime>(
  ambient: TRuntime | null | undefined,
  fallback: TRuntime,
): TRuntime {
  return ambient ?? fallback;
}

export function shouldWrapWithPluginSdk(sdk: unknown): boolean {
  return sdk !== undefined && sdk !== null;
}

export function requirePluginContext(sdk: ClientPluginSdk | null): ClientPluginSdk {
  if (sdk === null) throw new Error(PLUGIN_CONTEXT_ERROR);
  return sdk;
}

export interface HostStoreSelectionCache<T> {
  readonly hasValue: boolean;
  readonly value: T;
}

export function initialHostStoreSelectionCache<T>(): HostStoreSelectionCache<T> {
  return { hasValue: false, value: undefined as T };
}

/**
 * Compute a selected snapshot and preserve the previous value reference when
 * `isEqual` says it is unchanged (the stable snapshot contract React requires).
 */
export function selectHostStoreCached<TRaw>(
  raw: TRaw,
  selector: undefined,
  isEqual: (a: TRaw, b: TRaw) => boolean,
  cache: HostStoreSelectionCache<TRaw>,
): HostStoreSelectionCache<TRaw>;
export function selectHostStoreCached<TRaw, TSelected>(
  raw: TRaw,
  selector: (state: TRaw) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean,
  cache: HostStoreSelectionCache<TSelected>,
): HostStoreSelectionCache<TSelected>;
export function selectHostStoreCached<TRaw, TSelected>(
  raw: TRaw,
  selector: ((state: TRaw) => TSelected) | undefined,
  isEqual: (a: TSelected, b: TSelected) => boolean,
  cache: HostStoreSelectionCache<TSelected>,
): HostStoreSelectionCache<TSelected>;
export function selectHostStoreCached(
  raw: unknown,
  selector: ((state: unknown) => unknown) | undefined,
  isEqual: (a: unknown, b: unknown) => boolean,
  cache: HostStoreSelectionCache<unknown>,
): HostStoreSelectionCache<unknown> {
  // Without a selector the raw snapshot is the selection, so no cast is needed.
  const next = selector === undefined ? raw : selector(raw);
  if (cache.hasValue && isEqual(cache.value, next)) return cache;
  return { hasValue: true, value: next };
}

export function decodePluginStorageValue<T>(
  raw: unknown,
  defaultValue: T,
  normalize: (raw: unknown) => T | undefined,
): T {
  if (raw === undefined) return defaultValue;
  const normalized = normalize(raw);
  return normalized !== undefined ? normalized : defaultValue;
}

export function resolvePluginStorageNextValue<T>(next: T | ((prev: T) => T), base: T): T {
  return typeof next === 'function' ? (next as (prev: T) => T)(base) : next;
}

export function extensionContributionsUseContext(args: readonly unknown[]): boolean {
  return args.length > 0 && args[0] !== undefined;
}

export function resolveCapabilityScope(
  ambient: ScopeSnapshot,
  extra: ScopeSnapshot | undefined,
): ScopeSnapshot {
  return extra ? mergeScopes(ambient, extra) : ambient;
}

/**
 * React bindings for the client plugin SDK (`<PluginProvider>`, `<ScopeProvider>`,
 * `useHostStore`, `useExtensionContributions`). Kept out of
 * `@dirijen/web-sdk/client` so the headless entrypoint stays component-free.
 */

import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ExtensionPoint, RegisteredContribution } from '../../shared/extension-registry.ts';
import type { ClientPluginSdk } from './context.ts';
import type { HostStoreSnapshot } from './host-store.ts';
import {
  decodePluginStorageValue,
  extensionContributionsUseContext,
  initialHostStoreSelectionCache,
  requirePluginContext,
  resolveCapabilityScope,
  resolvePluginStorageNextValue,
  selectHostStoreCached,
  shouldWrapWithPluginSdk,
} from './react-bindings-policy.ts';
import { resolveRuntimeExtensionPoint, useClientRuntime } from './runtime-react.ts';
import { type CapabilityToken, mergeScopes, type ScopeSnapshot } from './scope-tree.ts';
import { type ClientPluginStorageScope, resolveKvScopeKey } from './storage.ts';

const PluginContext = createContext<ClientPluginSdk | null>(null);
const ScopeContext = createContext<ScopeSnapshot>({});

export {
  ClientRuntimeProvider,
  useClientRuntime,
  useOptionalClientRuntime,
} from './runtime-react.ts';

export function PluginProvider({ sdk, children }: { sdk: ClientPluginSdk; children?: ReactNode }) {
  return createElement(PluginContext.Provider, { value: sdk }, children);
}

/** Read the enclosing plugin's `ClientPluginSdk`, throwing when outside `<PluginProvider>`. */
export function usePluginContext(): ClientPluginSdk {
  return requirePluginContext(useContext(PluginContext));
}

/** Ergonomic alias for `usePluginContext()`. */
export function usePluginSdk(): ClientPluginSdk {
  return usePluginContext();
}

/** Read the enclosing plugin's `ClientPluginSdk`, or `null` inside non-plugin host UI. */
export function useOptionalPluginSdk(): ClientPluginSdk | null {
  return useContext(PluginContext);
}

/**
 * Wrap `node` with `<PluginProvider sdk={...}>` when `sdk` is present so host
 * extension boundaries inject ambient SDK context automatically.
 */
export function renderWithPluginSdk(sdk: unknown, node: ReactNode): ReactNode {
  if (!shouldWrapWithPluginSdk(sdk)) return node;
  return createElement(PluginProvider, { sdk: sdk as ClientPluginSdk }, node);
}

/**
 * Provides hierarchical `ScopeSnapshot` metadata (merging with parent scopes)
 * and updates global focus tracking when pointer or keyboard focus enters.
 */
export function ScopeProvider({
  value,
  trackFocus = true,
  children,
}: {
  readonly value: ScopeSnapshot;
  readonly trackFocus?: boolean;
  readonly children?: ReactNode;
}) {
  const parent = useContext(ScopeContext);
  const runtime = useClientRuntime();
  const merged = useMemo(() => mergeScopes(parent, value), [parent, value]);
  const provided = createElement(ScopeContext.Provider, { value: merged }, children);
  if (!trackFocus) return provided;

  return createElement(
    'div',
    {
      className: 'contents',
      onFocusCapture: () => runtime.scopes.setActive(merged),
      onPointerDownCapture: () => runtime.scopes.setActive(merged),
    },
    provided,
  );
}

/** Read the nearest enclosing `ScopeSnapshot` (`workspaceId`, `paneId`, `sessionId`, `surface`). */
export function useScope(): ScopeSnapshot {
  return useContext(ScopeContext);
}

/** Subscribe reactively to a slice of the host client domain store (`sdk.store`). */
export function useHostStore(): HostStoreSnapshot;
export function useHostStore<TSelected>(
  selector: (state: HostStoreSnapshot) => TSelected,
  isEqual?: (a: TSelected, b: TSelected) => boolean,
): TSelected;
export function useHostStore<TSelected = HostStoreSnapshot>(
  selector?: (state: HostStoreSnapshot) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = Object.is,
): TSelected {
  const runtime = useClientRuntime();
  const store = runtime.hostStore;
  const cachedRef = useRef(initialHostStoreSelectionCache<TSelected>());

  const getSnapshot = (): TSelected => {
    const raw = store.getState();
    cachedRef.current = selectHostStoreCached(raw, selector, isEqual, cachedRef.current);
    return cachedRef.current.value;
  };

  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/** Register a capability implementation for the duration of the enclosing component's mount. */
export function useProvideScopedCapability<TCapability>(
  token: CapabilityToken<TCapability>,
  instance: TCapability | null | undefined,
  extraScope?: ScopeSnapshot,
): void {
  const runtime = useClientRuntime();
  const ambientScope = useScope();
  const scope = useMemo(() => resolveCapabilityScope(ambientScope, extraScope), [ambientScope, extraScope]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const scopeKey = JSON.stringify(scope);
  useEffect(() => {
    void scopeKey;
    if (instance === null || instance === undefined) return;
    return runtime.scopes.provide(token, scopeRef.current, instance);
  }, [instance, runtime, scopeKey, token]);
}

/** Reactively resolve a scoped capability handle matching `explicitScope` or ambient focus. */
export function useScopedCapability<TCapability>(
  token: CapabilityToken<TCapability>,
  explicitScope?: ScopeSnapshot,
): TCapability | undefined {
  const runtime = useClientRuntime();
  const version = useSyncExternalStore(
    runtime.scopes.subscribe,
    runtime.scopes.getSnapshot,
    runtime.scopes.getSnapshot,
  );
  return useMemo(() => {
    void version;
    return runtime.scopes.resolve(token, explicitScope);
  }, [explicitScope, runtime, token, version]);
}

/**
 * Subscribe cleanly to any `ExtensionPoint<TSpec, TContext>` via `useSyncExternalStore`.
 */
export function useExtensionContributions<TSpec, TContext = unknown>(
  point: ExtensionPoint<TSpec, TContext>,
  ...contextArg: TContext extends undefined ? [context?: TContext] : [context?: TContext]
): readonly RegisteredContribution<TSpec, TContext>[] {
  const runtime = useClientRuntime();
  const resolvedPoint = resolveRuntimeExtensionPoint(runtime, point);
  const version = useSyncExternalStore(
    resolvedPoint.subscribe,
    resolvedPoint.getSnapshot,
    resolvedPoint.getSnapshot,
  );
  const hasContext = extensionContributionsUseContext(contextArg);
  const ctx = contextArg[0];
  return useMemo(() => {
    void version;
    return hasContext ? resolvedPoint.resolved(ctx) : resolvedPoint.resolved();
  }, [hasContext, ctx, resolvedPoint, version]);
}

/** Reactively read and update the enclosing plugin's validated manifest settings. */
export function usePluginSettings(): readonly [
  Record<string, unknown>,
  (patch: Record<string, unknown>) => Promise<void>,
] {
  const sdk = usePluginContext();
  const version = useSyncExternalStore(
    sdk.settings.subscribe,
    sdk.settings.getSnapshot,
    sdk.settings.getSnapshot,
  );
  const current = useMemo(() => {
    void version;
    return sdk.settings.get();
  }, [sdk.settings, version]);
  const update = useCallback((patch: Record<string, unknown>) => sdk.settings.update(patch), [sdk.settings]);
  return [current, update] as const;
}

/**
 * Reactively read, persist, and multi-tab sync plugin KV state across
 * `'local'` (browser) or `'global' | { workspaceId } | { sessionId }` (SQLite
 * `plugin_kv` + SSE). Zero custom server routes needed.
 */
export function usePluginStorage<T>(
  key: string,
  options: {
    readonly scope?: ClientPluginStorageScope | undefined;
    readonly defaultValue: T;
    /** Validator/migrator for legacy or untrusted persisted JSON; returning `undefined` falls back to `defaultValue`. */
    readonly normalize: (raw: unknown) => T | undefined;
  },
): readonly [
  T,
  (next: T | ((prev: T) => T)) => Promise<void>,
  { readonly loading: boolean; readonly remove: () => Promise<void> },
] {
  const sdk = useOptionalPluginSdk();
  const scopeKey = resolveKvScopeKey(options.scope ?? 'global');
  const [rev, setRev] = useState(0);
  const defaultRef = useRef(options.defaultValue);
  defaultRef.current = options.defaultValue;
  const normalizeRef = useRef(options.normalize);
  normalizeRef.current = options.normalize;

  useEffect(() => {
    if (sdk === null) return;
    const unsub = sdk.storage.subscribe(key, scopeKey, () => setRev((n) => n + 1));
    if (!sdk.storage.isLoaded(key, scopeKey)) {
      void sdk.storage.load(key, scopeKey).finally(() => setRev((n) => n + 1));
    }
    return unsub;
  }, [key, scopeKey, sdk]);

  const decodeValue = useCallback(
    (raw: unknown): T => decodePluginStorageValue(raw, defaultRef.current, normalizeRef.current),
    [],
  );

  const loading = sdk !== null && !sdk.storage.isLoaded(key, scopeKey);
  const stored = sdk?.storage.getSync(key, scopeKey);
  const value = decodeValue(stored);
  void rev;

  const setValue = useCallback(
    async (next: T | ((prev: T) => T)): Promise<void> => {
      if (sdk === null) return;
      const currentRaw = sdk.storage.getSync(key, scopeKey);
      const base = decodeValue(currentRaw);
      const resolved = resolvePluginStorageNextValue(next, base);
      await sdk.storage.set(key, resolved, scopeKey);
    },
    [decodeValue, key, scopeKey, sdk],
  );

  const remove = useCallback(async (): Promise<void> => {
    if (sdk === null) return;
    await sdk.storage.delete(key, scopeKey);
  }, [key, scopeKey, sdk]);

  return [value, setValue, { loading, remove }] as const;
}

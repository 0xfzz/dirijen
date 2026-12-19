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
import { getHostStore, type HostStoreSnapshot } from './host-store.ts';
import {
  type CapabilityToken,
  getScopeRuntimeSnapshot,
  mergeScopes,
  provideScopedCapability,
  resolveScopedCapability,
  type ScopeSnapshot,
  setActiveScope,
  subscribeScopeRuntime,
} from './scope-tree.ts';
import { type ClientPluginStorageScope, resolveKvScopeKey } from './storage.ts';

const PluginContext = createContext<ClientPluginSdk | null>(null);
const ScopeContext = createContext<ScopeSnapshot>({});

export function PluginProvider({ sdk, children }: { sdk: ClientPluginSdk; children?: ReactNode }) {
  return createElement(PluginContext.Provider, { value: sdk }, children);
}

/** Read the enclosing plugin's `ClientPluginSdk`, throwing when outside `<PluginProvider>`. */
export function usePluginContext(): ClientPluginSdk {
  const sdk = useContext(PluginContext);
  if (sdk === null) throw new Error('usePluginContext must be used inside <PluginProvider>');
  return sdk;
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
  if (sdk === undefined || sdk === null) return node;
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
  const merged = useMemo(() => mergeScopes(parent, value), [parent, value]);
  const provided = createElement(ScopeContext.Provider, { value: merged }, children);
  if (!trackFocus) return provided;

  return createElement(
    'div',
    {
      className: 'contents',
      onFocusCapture: () => setActiveScope(merged),
      onPointerDownCapture: () => setActiveScope(merged),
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
  const store = getHostStore();
  const cachedRef = useRef<{ readonly hasValue: boolean; value: TSelected }>({
    hasValue: false,
    value: undefined as TSelected,
  });

  const getSnapshot = (): TSelected => {
    const raw = store.getState();
    const next = selector ? selector(raw) : (raw as TSelected);
    if (cachedRef.current.hasValue && isEqual(cachedRef.current.value, next)) {
      return cachedRef.current.value;
    }
    cachedRef.current = { hasValue: true, value: next };
    return next;
  };

  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/** Register a capability implementation for the duration of the enclosing component's mount. */
export function useProvideScopedCapability<TCapability>(
  token: CapabilityToken<TCapability>,
  instance: TCapability | null | undefined,
  extraScope?: ScopeSnapshot,
): void {
  const ambientScope = useScope();
  const scope = useMemo(
    () => (extraScope ? mergeScopes(ambientScope, extraScope) : ambientScope),
    [ambientScope, extraScope],
  );
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const scopeKey = JSON.stringify(scope);
  useEffect(() => {
    void scopeKey;
    if (instance === null || instance === undefined) return;
    return provideScopedCapability(token, scopeRef.current, instance);
  }, [instance, scopeKey, token]);
}

/** Reactively resolve a scoped capability handle matching `explicitScope` or ambient focus. */
export function useScopedCapability<TCapability>(
  token: CapabilityToken<TCapability>,
  explicitScope?: ScopeSnapshot,
): TCapability | undefined {
  const version = useSyncExternalStore(
    subscribeScopeRuntime,
    getScopeRuntimeSnapshot,
    getScopeRuntimeSnapshot,
  );
  return useMemo(() => {
    void version;
    return resolveScopedCapability(token, explicitScope);
  }, [explicitScope, token, version]);
}

/**
 * Subscribe cleanly to any `ExtensionPoint<TSpec, TContext>` via `useSyncExternalStore`.
 */
export function useExtensionContributions<TSpec, TContext = unknown>(
  point: ExtensionPoint<TSpec, TContext>,
  ...contextArg: TContext extends undefined ? [context?: TContext] : [context?: TContext]
): readonly RegisteredContribution<TSpec, TContext>[] {
  const version = useSyncExternalStore(point.subscribe, point.getSnapshot, point.getSnapshot);
  const hasContext = contextArg.length > 0 && contextArg[0] !== undefined;
  const ctx = contextArg[0];
  return useMemo(() => {
    void version;
    return hasContext ? point.resolved(ctx) : point.resolved();
  }, [point, version, hasContext, ctx]);
}

/** Reactively read and update the enclosing plugin's validated manifest settings. */
export function usePluginSettings<T = Record<string, unknown>>(): readonly [
  T,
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
    return sdk.settings.get<T>();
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
    /** Optional validator/migrator for legacy or untrusted persisted JSON; returning `undefined` falls back to `defaultValue`. */
    readonly normalize?: ((raw: unknown) => T | undefined) | undefined;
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

  const decodeValue = useCallback((raw: unknown): T => {
    if (raw === undefined) return defaultRef.current;
    if (normalizeRef.current === undefined) return raw as T;
    const normalized = normalizeRef.current(raw);
    return normalized !== undefined ? normalized : defaultRef.current;
  }, []);

  const loading = sdk !== null && !sdk.storage.isLoaded(key, scopeKey);
  const stored = sdk?.storage.getSync<unknown>(key, scopeKey);
  const value = decodeValue(stored);
  void rev;

  const setValue = useCallback(
    async (next: T | ((prev: T) => T)): Promise<void> => {
      if (sdk === null) return;
      const currentRaw = sdk.storage.getSync<unknown>(key, scopeKey);
      const base = decodeValue(currentRaw);
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(base) : next;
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

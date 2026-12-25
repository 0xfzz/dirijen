/**
 * Unified reactive `ExtensionPoint<TSpec, TContext>` primitive shared across
 * `@dirijen/web-sdk`, `@dirijen/web`, and external plugins.
 *
 * Built-in features self-host on the same extension points at
 * `layer: 'builtin', priority: 0` so higher-priority plugins can add, reorder,
 * wrap, or replace any built-in contribution cleanly.
 */

import { toError } from '@dirijen/protocol';
import { PLUGIN_LAYER_RANK, type PluginCapability, type PluginLayer } from '../plugins/manifest.ts';

export type ExtensionCapabilityRequirement = PluginCapability | readonly PluginCapability[];

export type ExtensionPointErrorReporter = (event: {
  readonly pluginId: string;
  readonly error: Error;
}) => void;

export interface RegisteredContribution<TSpec, TContext = unknown> {
  readonly id: string;
  readonly pluginId: string;
  readonly layer: PluginLayer;
  readonly priority: number;
  readonly order: number;
  readonly seq: number;
  readonly sdk?: unknown;
  readonly when?: ((context: TContext) => boolean) | undefined;
  readonly spec: TSpec;
}

export interface ExtensionContributionInput<TSpec, TContext = unknown> {
  readonly id?: string | undefined;
  readonly pluginId?: string | undefined;
  readonly layer?: PluginLayer | undefined;
  readonly priority?: number | undefined;
  readonly order?: number | undefined;
  readonly sdk?: unknown;
  readonly when?: ((context: TContext) => boolean) | undefined;
  readonly spec: TSpec;
}

export interface ExtensionPointDescriptor<TSpec, TContext = unknown> {
  readonly id: string;
  readonly capability?: ExtensionCapabilityRequirement | undefined;
  /**
   * When true (default), `resolved()` collapses colliding `id`s keeping the
   * highest-precedence registration (`priority` desc, then latest registration).
   */
  readonly dedupeById?: boolean | undefined;
  readonly sort?: (
    a: RegisteredContribution<TSpec, TContext>,
    b: RegisteredContribution<TSpec, TContext>,
  ) => number;
}

export interface ExtensionPoint<TSpec, TContext = unknown> {
  readonly descriptor: ExtensionPointDescriptor<TSpec, TContext>;
  contribute(input: ExtensionContributionInput<TSpec, TContext>): () => void;
  /** Active contributions in sort order (filtered by `when` when `context` is evaluated). */
  list(
    context?: TContext,
    onError?: ExtensionPointErrorReporter,
  ): readonly RegisteredContribution<TSpec, TContext>[];
  /** Resolved contributions (deduped by `id` if enabled on the descriptor). */
  resolved(
    context?: TContext,
    onError?: ExtensionPointErrorReporter,
  ): readonly RegisteredContribution<TSpec, TContext>[];
  find(id: string): RegisteredContribution<TSpec, TContext> | undefined;
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
  /** Remove all contributions and listeners (runtime container disposal). */
  dispose(): void;
}

export type ExtensionPointCollisionPolicy = 'error' | 'replace';

export interface ExtensionPointRegistry {
  create<TSpec, TContext = unknown>(
    descriptor: ExtensionPointDescriptor<TSpec, TContext>,
  ): ExtensionPoint<TSpec, TContext>;
  get<TSpec = unknown, TContext = unknown>(id: string): ExtensionPoint<TSpec, TContext> | undefined;
  list(): readonly ExtensionPoint<unknown, unknown>[];
  has(id: string): boolean;
  dispose(): void;
}

export interface ExtensionPointRegistryOptions {
  /**
   * Deterministic same-id behavior for point creation in one catalog. The
   * default rejects collisions so two owners cannot silently shadow each other.
   */
  readonly onCollision?: ExtensionPointCollisionPolicy;
}

/** Backwards-compatible alias of the single shared layer-rank table. */
export const LAYER_RANK: Readonly<Record<PluginLayer, number>> = PLUGIN_LAYER_RANK;

export function pluginLayerRank(layer: string): number {
  return (PLUGIN_LAYER_RANK as Readonly<Record<string, number>>)[layer] ?? PLUGIN_LAYER_RANK.user;
}

function compareWinner<TSpec, TContext>(
  a: RegisteredContribution<TSpec, TContext>,
  b: RegisteredContribution<TSpec, TContext>,
): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const rankDiff = pluginLayerRank(b.layer) - pluginLayerRank(a.layer);
  if (rankDiff !== 0) return rankDiff;
  return b.seq - a.seq;
}

function defaultSort<TSpec, TContext>(
  a: RegisteredContribution<TSpec, TContext>,
  b: RegisteredContribution<TSpec, TContext>,
): number {
  return a.order - b.order || b.priority - a.priority || a.id.localeCompare(b.id) || a.seq - b.seq;
}

function evaluateWhen<TSpec, TContext>(
  entry: RegisteredContribution<TSpec, TContext>,
  context: TContext | undefined,
  hasContextArg: boolean,
  onError?: ExtensionPointErrorReporter,
): boolean {
  if (entry.when === undefined || !hasContextArg) return true;
  try {
    return entry.when(context as TContext);
  } catch (error) {
    onError?.({
      pluginId: entry.pluginId,
      error: toError(error),
    });
    return false;
  }
}

function createPointImplementation<TSpec, TContext>(
  descriptor: ExtensionPointDescriptor<TSpec, TContext>,
): ExtensionPoint<TSpec, TContext> {
  const entries: RegisteredContribution<TSpec, TContext>[] = [];
  const listeners = new Set<() => void>();
  const sortFn = descriptor.sort ?? defaultSort;
  const dedupeById = descriptor.dedupeById ?? true;

  let version = 0;
  let seqCounter = 0;
  let autoId = 0;
  let cachedSorted: readonly RegisteredContribution<TSpec, TContext>[] | null = null;
  let cachedResolved: readonly RegisteredContribution<TSpec, TContext>[] | null = null;

  const invalidate = (): void => {
    version += 1;
    cachedSorted = null;
    cachedResolved = null;
    for (const listener of listeners) {
      listener();
    }
  };

  const getAllSorted = (): readonly RegisteredContribution<TSpec, TContext>[] => {
    if (cachedSorted !== null) return cachedSorted;
    cachedSorted = [...entries].sort(sortFn);
    return cachedSorted;
  };

  const getAllResolved = (): readonly RegisteredContribution<TSpec, TContext>[] => {
    if (!dedupeById) return getAllSorted();
    if (cachedResolved !== null) return cachedResolved;
    const winners = new Map<string, RegisteredContribution<TSpec, TContext>>();
    for (const entry of entries) {
      const prev = winners.get(entry.id);
      if (prev === undefined || compareWinner(entry, prev) < 0) {
        winners.set(entry.id, entry);
      }
    }
    cachedResolved = [...winners.values()].sort(sortFn);
    return cachedResolved;
  };

  const point: ExtensionPoint<TSpec, TContext> = {
    descriptor,
    contribute(input) {
      autoId += 1;
      seqCounter += 1;
      const pluginId = input.pluginId ?? 'plugin';
      const entry: RegisteredContribution<TSpec, TContext> = {
        id: input.id ?? `${pluginId}:${descriptor.id}:${autoId}`,
        pluginId,
        layer: input.layer ?? 'user',
        priority: input.priority ?? 0,
        order: input.order ?? 100,
        seq: seqCounter,
        ...(input.sdk !== undefined ? { sdk: input.sdk } : {}),
        ...(input.when !== undefined ? { when: input.when } : {}),
        spec: input.spec,
      };
      entries.push(entry);
      invalidate();

      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const idx = entries.indexOf(entry);
        if (idx >= 0) {
          entries.splice(idx, 1);
          invalidate();
        }
      };
    },
    list(...args) {
      const hasContextArg = args.length > 0;
      const [context, onError] = args;
      const all = getAllSorted();
      if (!hasContextArg) return all;
      return all.filter((entry) => evaluateWhen(entry, context, true, onError));
    },
    resolved(...args) {
      const hasContextArg = args.length > 0;
      const [context, onError] = args;
      const all = getAllResolved();
      if (!hasContextArg) return all;
      return all.filter((entry) => evaluateWhen(entry, context, true, onError));
    },
    find(id) {
      return getAllResolved().find((entry) => entry.id === id);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return version;
    },
    dispose() {
      entries.length = 0;
      listeners.clear();
      cachedSorted = null;
      cachedResolved = null;
      version += 1;
    },
  };

  return point;
}

/**
 * Create an isolated extension-point catalog. Client runtimes own one each; the
 * module-level default catalog below exists only for shared/server contracts
 * during the client-container migration.
 */
export function createExtensionPointRegistry(
  options: ExtensionPointRegistryOptions = {},
): ExtensionPointRegistry {
  const policy = options.onCollision ?? 'error';
  const catalog = new Map<string, ExtensionPoint<unknown, unknown>>();

  return {
    create<TSpec, TContext = unknown>(
      descriptor: ExtensionPointDescriptor<TSpec, TContext>,
    ): ExtensionPoint<TSpec, TContext> {
      const existing = catalog.get(descriptor.id);
      if (existing !== undefined) {
        if (policy === 'replace') {
          existing.dispose();
          catalog.delete(descriptor.id);
        } else {
          throw new Error(`Extension point "${descriptor.id}" is already registered`);
        }
      }
      const point = createPointImplementation(descriptor);
      catalog.set(descriptor.id, point as ExtensionPoint<unknown, unknown>);
      return point;
    },
    get<TSpec = unknown, TContext = unknown>(id: string): ExtensionPoint<TSpec, TContext> | undefined {
      return catalog.get(id) as ExtensionPoint<TSpec, TContext> | undefined;
    },
    list(): readonly ExtensionPoint<unknown, unknown>[] {
      return [...catalog.values()];
    },
    has(id: string): boolean {
      return catalog.has(id);
    },
    dispose(): void {
      for (const point of catalog.values()) point.dispose();
      catalog.clear();
    },
  };
}

/**
 * Shared/server extension-point catalog allowlist (Phase 2). `promptReferenceKindExtensionPoint`,
 * server hooks, and server markdown points live here until server-side ownership migrates;
 * every client runtime extension point uses its own `createExtensionPointRegistry()`.
 */
const defaultExtensionPointRegistry = createExtensionPointRegistry({ onCollision: 'error' });

export function getExtensionPoint<TSpec = unknown, TContext = unknown>(
  id: string,
): ExtensionPoint<TSpec, TContext> | undefined {
  return defaultExtensionPointRegistry.get<TSpec, TContext>(id);
}

export function listExtensionPoints(): readonly ExtensionPoint<unknown, unknown>[] {
  return defaultExtensionPointRegistry.list();
}

export function createExtensionPoint<TSpec, TContext = unknown>(
  descriptor: ExtensionPointDescriptor<TSpec, TContext>,
  options?: { readonly registry?: ExtensionPointRegistry },
): ExtensionPoint<TSpec, TContext> {
  return options?.registry
    ? options.registry.create(descriptor)
    : defaultExtensionPointRegistry.create(descriptor);
}

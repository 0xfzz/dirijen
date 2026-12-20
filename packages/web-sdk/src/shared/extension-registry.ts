/**
 * Unified reactive `ExtensionPoint<TSpec, TContext>` primitive shared across
 * `@dirijen/web-sdk`, `@dirijen/web`, and external plugins.
 *
 * Built-in features self-host on the same extension points at
 * `layer: 'builtin', priority: 0` so higher-priority plugins can add, reorder,
 * wrap, or replace any built-in contribution cleanly.
 */

import { toError } from '@dirijen/protocol';
import type { PluginCapability, PluginLayer } from '../plugins/manifest.ts';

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
}

const LAYER_RANK: Readonly<Record<PluginLayer, number>> = {
  kernel: 0,
  builtin: 1,
  harness: 2,
  user: 3,
  override: 4,
};

function compareWinner<TSpec, TContext>(
  a: RegisteredContribution<TSpec, TContext>,
  b: RegisteredContribution<TSpec, TContext>,
): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const rankDiff = (LAYER_RANK[b.layer] ?? 3) - (LAYER_RANK[a.layer] ?? 3);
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

const extensionPointCatalog = new Map<string, ExtensionPoint<unknown, unknown>>();

export function getExtensionPoint<TSpec = unknown, TContext = unknown>(
  id: string,
): ExtensionPoint<TSpec, TContext> | undefined {
  return extensionPointCatalog.get(id) as ExtensionPoint<TSpec, TContext> | undefined;
}

export function listExtensionPoints(): readonly ExtensionPoint<unknown, unknown>[] {
  return [...extensionPointCatalog.values()];
}

export function createExtensionPoint<TSpec, TContext = unknown>(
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
  };

  extensionPointCatalog.set(descriptor.id, point as ExtensionPoint<unknown, unknown>);
  return point;
}

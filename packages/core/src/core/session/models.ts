/**
 * The model catalogue: which models an adapter offers.
 *
 * A list comes from the adapter's own `models()` (a list command), else from
 * what a handshake offered. In-memory on purpose: lists change with the harness
 * version and account, so a stale disk cache would mislead.
 */

import type { Model } from '../../contract/adapter.ts';
import type { CoreCtx } from '../ctx.ts';
import { ModelError } from '../errors.ts';
import type { Registry } from '../registry.ts';

export interface ModelCatalog {
  list(adapterId: string, refresh?: boolean): Promise<Model[]>;
  /**
   * Validate against the known list, when there is one. An empty or unknown list
   * passes: "we could not list" must never block a model the harness accepts.
   */
  assertKnown(adapterId: string, model: string): Promise<void>;
  /** A handshake offered these; remember them for an adapter with no list command. */
  learn(adapterId: string, models: Model[]): void;
  /**
   * Forget everything cached for an adapter (hot-replace / unregister).
   *
   * A reloaded wrapper may speak to a different binary, account or version, so a
   * cached catalogue is stale by definition — keeping it would offer models the
   * new configuration cannot run.
   */
  invalidate(adapterId: string): void;
}

export interface ModelCatalogDeps {
  ctx: CoreCtx;
  registry: Registry;
  env?: Record<string, string>;
}

export function createModelCatalog(deps: ModelCatalogDeps): ModelCatalog {
  const { ctx, registry } = deps;
  const cache = new Map<string, Model[]>();
  const learned = new Map<string, Model[]>();

  const list: ModelCatalog['list'] = async (adapterId, refresh = false) => {
    const cached = cache.get(adapterId);
    if (!refresh && cached) return cached;

    const adapter = registry.get(adapterId);
    let models: Model[] = [];
    if (adapter.models) {
      try {
        models = await adapter.models(deps.env);
      } catch (error) {
        ctx.log.warn({ msg: 'listing models failed', adapter: adapterId, error: String(error) });
      }
    }
    if (models.length === 0) models = learned.get(adapterId) ?? [];
    if (models.length > 0) cache.set(adapterId, models);
    return models;
  };

  return {
    list,

    async assertKnown(adapterId, model) {
      const known = await list(adapterId).catch(() => [] as Model[]);
      if (known.length === 0 || known.some((m) => m.id === model)) return;
      throw new ModelError(
        'MODEL_UNKNOWN',
        `'${model}' is not a model '${registry.get(adapterId).name}' offers`,
      );
    },

    learn(adapterId, models) {
      learned.set(adapterId, models);
      // Only replaces a list that came from a handshake, never a listed one.
      if (!registry.get(adapterId).models) cache.set(adapterId, models);
    },

    invalidate(adapterId) {
      cache.delete(adapterId);
      learned.delete(adapterId);
    },
  };
}

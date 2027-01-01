/**
 * Context window sizes for a model list whose list command does not print them.
 * A harness keeps them elsewhere (a cache file, a server API); this joins the two.
 */
import type { AgentAdapter, Model } from '@dirijen/protocol/adapter';

const usable = (window: number | undefined): window is number =>
  window !== undefined && Number.isFinite(window) && window > 0;

/** A window already on the model wins; an unusable one from the catalogue is ignored. */
export function applyModelWindows(models: readonly Model[], windows: ReadonlyMap<string, number>): Model[] {
  return models.map((model) => {
    if (usable(model.contextWindow)) return model;
    const window = windows.get(model.id);
    return usable(window) ? { ...model, contextWindow: window } : model;
  });
}

/** Wrap `adapter.models` so each listed model carries the window `read` knows. */
export function withModelWindows(
  adapter: AgentAdapter,
  read: (env?: Record<string, string>) => Promise<ReadonlyMap<string, number>>,
): AgentAdapter {
  const listed = adapter.models;
  if (!listed) return adapter;
  return {
    ...adapter,
    models: async (env) => {
      const models = await listed(env);
      if (models.length === 0) return models;
      // Sizes are an extra: an unreadable catalogue must not cost the model list.
      const windows = await read(env).catch(() => new Map<string, number>());
      return applyModelWindows(models, windows);
    },
  };
}

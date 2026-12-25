import type { PluginLayer } from '../../plugins/manifest.ts';
import type { PluginChangeExtractor } from './change-extractors-core.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';

export * from './change-extractors-core.ts';

export const changeExtractorExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.changeExtractor,
);

/** Register an extractor. Returns a disposer that removes exactly this entry. */
export function registerChangeExtractor<TChange, TContext>(
  extractor: PluginChangeExtractor<TChange, TContext>,
  options: { readonly pluginId?: string; readonly layer?: PluginLayer } = {},
): () => void {
  return getDefaultClientRuntime().changeExtractors.register(extractor, options);
}

/** Registered extractors, highest priority first, ties broken by registration order. */
export function listRegisteredChangeExtractors<TChange, TContext>(): readonly PluginChangeExtractor<
  TChange,
  TContext
>[] {
  return getDefaultClientRuntime().changeExtractors.list<TChange, TContext>();
}

/** Subscribe to extractor additions, replacements, or disposals. */
export function subscribeChangeExtractors(listener: () => void): () => void {
  return getDefaultClientRuntime().changeExtractors.subscribe(listener);
}

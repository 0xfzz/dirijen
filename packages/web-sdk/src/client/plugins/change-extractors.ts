/**
 * Declarative, reactive change-extractor registry backed by `createExtensionPoint`.
 *
 * A transcript needs to turn a harness's tool call into "these files changed".
 * Extractors declare priority order, support `PluginLayer` precedence, and
 * notify UI subscribers automatically when plugins load, reload, or disable.
 */

import type { PluginLayer } from '../../plugins/manifest.ts';
import { createExtensionPoint } from '../../shared/extension-registry.ts';

export interface PluginChangeExtractor<TChange = unknown, TContext = unknown> {
  /** Stable id (diagnostics + replacement of an earlier registration). */
  readonly id: string;
  /** Higher runs first. Default 0. */
  readonly priority?: number;
  /** Return the changes this tool call made, or `[]` to let the next one try. */
  readonly extract: (context: TContext) => readonly TChange[];
}

export const changeExtractorExtensionPoint = createExtensionPoint<PluginChangeExtractor<unknown, unknown>>({
  id: 'transcript.changeExtractor',
  capability: 'display:translate',
  dedupeById: true,
  sort: (a, b) => b.priority - a.priority || a.seq - b.seq,
});

const activeDisposers = new Map<string, () => void>();

/** Register an extractor. Returns a disposer that removes exactly this entry. */
export function registerChangeExtractor<TChange, TContext>(
  extractor: PluginChangeExtractor<TChange, TContext>,
  options: { readonly pluginId?: string; readonly layer?: PluginLayer } = {},
): () => void {
  if (typeof extractor.id !== 'string' || extractor.id.trim() === '') {
    throw new Error('registerChangeExtractor: extractor.id must be a non-empty string');
  }
  if (typeof extractor.extract !== 'function') {
    throw new Error(`registerChangeExtractor(${extractor.id}): extract must be a function`);
  }

  // Replace any earlier registration under the same id cleanly (even if priority decreased).
  activeDisposers.get(extractor.id)?.();

  const innerDispose = changeExtractorExtensionPoint.contribute({
    id: extractor.id,
    pluginId: options.pluginId,
    layer: options.layer ?? 'user',
    priority: extractor.priority ?? 0,
    spec: extractor as PluginChangeExtractor<unknown, unknown>,
  });

  const wrappedDispose = (): void => {
    if (activeDisposers.get(extractor.id) === wrappedDispose) {
      activeDisposers.delete(extractor.id);
    }
    innerDispose();
  };
  activeDisposers.set(extractor.id, wrappedDispose);
  return wrappedDispose;
}

/** Registered extractors, highest priority first, ties broken by registration order. */
export function listRegisteredChangeExtractors<TChange, TContext>(): readonly PluginChangeExtractor<
  TChange,
  TContext
>[] {
  return changeExtractorExtensionPoint
    .resolved()
    .map((entry) => entry.spec as PluginChangeExtractor<TChange, TContext>);
}

/** Subscribe to extractor additions, replacements, or disposals. */
export function subscribeChangeExtractors(listener: () => void): () => void {
  return changeExtractorExtensionPoint.subscribe(listener);
}

/** Test seam: forget every registration. */
export function clearRegisteredChangeExtractors(): void {
  for (const dispose of [...activeDisposers.values()]) dispose();
  activeDisposers.clear();
}

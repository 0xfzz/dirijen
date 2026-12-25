/**
 * Declarative, reactive change-extractor registry backed by `createExtensionPoint`.
 *
 * A transcript needs to turn a harness's tool call into "these files changed".
 * Extractors declare priority order, support `PluginLayer` precedence, and
 * notify UI subscribers automatically when plugins load, reload, or disable.
 * Each client runtime owns its extractor point and active-disposer map.
 */

import type { PluginLayer } from '../../plugins/manifest.ts';
import type { ExtensionPoint, ExtensionPointRegistry } from '../../shared/extension-registry.ts';

export interface PluginChangeExtractor<TChange = unknown, TContext = unknown> {
  /** Stable id (diagnostics + replacement of an earlier registration). */
  readonly id: string;
  /** Higher runs first. Default 0. */
  readonly priority?: number;
  /** Return the changes this tool call made, or `[]` to let the next one try. */
  readonly extract: (context: TContext) => readonly TChange[];
}

export interface ChangeExtractorRuntime {
  readonly point: ExtensionPoint<PluginChangeExtractor<unknown, unknown>>;
  register<TChange, TContext>(
    extractor: PluginChangeExtractor<TChange, TContext>,
    options?: { readonly pluginId?: string; readonly layer?: PluginLayer },
  ): () => void;
  list<TChange, TContext>(): readonly PluginChangeExtractor<TChange, TContext>[];
  subscribe(listener: () => void): () => void;
  /** Drop every extractor registered through this runtime. */
  clear(): void;
  dispose(): void;
}

export function createChangeExtractorExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<PluginChangeExtractor<unknown, unknown>> {
  return registry.create<PluginChangeExtractor<unknown, unknown>>({
    id: 'transcript.changeExtractor',
    capability: 'display:translate',
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.seq - b.seq,
  });
}

export function createChangeExtractorRuntime(
  point: ExtensionPoint<PluginChangeExtractor<unknown, unknown>>,
): ChangeExtractorRuntime {
  const activeDisposers = new Map<string, () => void>();

  const runtime: ChangeExtractorRuntime = {
    point,
    register<TChange, TContext>(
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

      const innerDispose = point.contribute({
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
    },
    list<TChange, TContext>(): readonly PluginChangeExtractor<TChange, TContext>[] {
      return point.resolved().map((entry) => entry.spec as PluginChangeExtractor<TChange, TContext>);
    },
    subscribe(listener) {
      return point.subscribe(listener);
    },
    clear() {
      for (const dispose of [...activeDisposers.values()]) dispose();
      activeDisposers.clear();
    },
    dispose() {
      runtime.clear();
      point.dispose();
    },
  };
  return runtime;
}

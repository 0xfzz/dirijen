import type { PluginLayer } from '../../plugins/manifest.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import type { ToolRendererMatchContext, ToolRendererSpec } from './tool-renderers-core.ts';

export * from './tool-renderers-core.ts';

export const toolRendererExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.toolRenderer,
);

/** Register a custom plugin tool renderer. Returns a disposer removing this entry. */
export function registerToolRenderer(
  spec: ToolRendererSpec,
  options: { readonly pluginId?: string; readonly layer?: PluginLayer } = {},
): () => void {
  return getDefaultClientRuntime().toolRenderers.register(spec, options);
}

/** Registered tool renderers, highest priority first. */
export function listRegisteredToolRenderers(): readonly ToolRendererSpec[] {
  return getDefaultClientRuntime().toolRenderers.list();
}

/** First matching tool renderer for the given context, or undefined. */
export function resolveRegisteredToolRenderer(ctx: ToolRendererMatchContext): ToolRendererSpec | undefined {
  return getDefaultClientRuntime().toolRenderers.resolve(ctx);
}

/** Subscribe to tool-renderer additions, replacements, or disposals. */
export function subscribeToolRenderers(listener: () => void): () => void {
  return getDefaultClientRuntime().toolRenderers.subscribe(listener);
}

import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import type { DirijenTheme } from './theme-registry-core.ts';

export * from './theme-registry-core.ts';

export const themeExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.theme,
);

export function subscribeThemeRegistry(listener: () => void): () => void {
  return getDefaultClientRuntime().theme.subscribe(listener);
}

export function getThemeRegistrySnapshot(): number {
  return getDefaultClientRuntime().theme.getSnapshot();
}

export function registerTheme(theme: DirijenTheme, options?: { readonly pluginId?: string }): () => void {
  return getDefaultClientRuntime().theme.registerTheme(theme, options);
}

export function getRegisteredThemes(): readonly DirijenTheme[] {
  return getDefaultClientRuntime().theme.getRegisteredThemes();
}

export function injectCssLayer(css: string, layerId?: string): () => void {
  return getDefaultClientRuntime().theme.injectCssLayer(css, layerId);
}

export function getInjectedCssLayers(): ReadonlyMap<string, string> {
  return getDefaultClientRuntime().theme.getInjectedCssLayers();
}

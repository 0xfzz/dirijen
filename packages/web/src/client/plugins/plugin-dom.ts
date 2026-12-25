/**
 * Narrow browser adapter for the plugin bootstrap surface.
 *
 * Keeps the unavoidable `document`/`window` lookups (stylesheet links and
 * `?safeMode=1`) in one injectable port so bootstrap tests and non-DOM hosts
 * can substitute deterministic behavior.
 */
export interface PluginDomPort {
  isBrowserSafeMode(): boolean;
  appendStyleLink(pluginId: string, href: string): void;
  removeStyleLinks(pluginId: string): void;
}

function escapeCssAttribute(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

export const browserPluginDom: PluginDomPort = {
  isBrowserSafeMode(): boolean {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('safeMode') === '1';
  },

  appendStyleLink(pluginId: string, href: string): void {
    if (typeof document === 'undefined') return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset['plugin'] = pluginId;
    document.head.appendChild(link);
  },

  removeStyleLinks(pluginId: string): void {
    if (typeof document === 'undefined') return;
    for (const node of document.querySelectorAll(`link[data-plugin="${escapeCssAttribute(pluginId)}"]`)) {
      node.remove();
    }
  },
};

/**
 * Shared plugin API/asset path layout.
 *
 * Pure string helpers (no Node/Hono imports) so the browser SDK, dev tooling,
 * and the host can all build the same URLs from one place.
 */

export const PLUGIN_API_PREFIX = '/api/plugins';
/** Directory beneath a plugin root that the host serves assets from. */
export const PLUGIN_DIST_DIR = 'dist';

/** Encode a host plugin id into its `/api/plugins/<id>` namespace. */
export function pluginApiBase(pluginId: string): string {
  const id = pluginId.trim();
  if (id === '') throw new Error('plugin id is required');
  return `${PLUGIN_API_PREFIX}/${encodeURIComponent(id)}`;
}

/**
 * Resolve a manifest `client`/`styles` entry (relative to the plugin root) to
 * a dist-relative asset path, or `null` when it escapes/misses `dist/`.
 */
export function pluginDistAssetPath(entry: string | undefined): string | null {
  if (entry === undefined) return null;
  const normalized = entry.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized === '' || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null;
  const prefix = `${PLUGIN_DIST_DIR}/`;
  if (!normalized.startsWith(prefix)) return null;
  const relative = normalized.slice(prefix.length);
  if (relative === '') return null;
  const segments = relative.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return segments.join('/');
}

/** Build the canonical asset URL for a manifest entry, or `null` if invalid. */
export function pluginAssetUrl(pluginId: string, entry: string | undefined): string | null {
  const relative = pluginDistAssetPath(entry);
  if (relative === null) return null;
  const encoded = relative
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${pluginApiBase(pluginId)}/assets/${encoded}`;
}

/** Recover the decoded dist-relative asset path from a plugin asset URL. */
export function pluginDistAssetPathFromUrl(pluginId: string, url: string | undefined): string | null {
  if (url === undefined) return null;
  const prefix = `${pluginApiBase(pluginId)}/assets/`;
  if (!url.startsWith(prefix)) return null;
  const raw = url.slice(prefix.length);
  if (raw === '') return null;
  try {
    const segments = raw.split('/').map((segment) => decodeURIComponent(segment));
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
    return segments.join('/');
  } catch {
    return null;
  }
}

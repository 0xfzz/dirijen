/**
 * Declarative registry of host control-plane API prefixes that plugins may
 * never shadow, override, or intercept with middleware.
 *
 * New host control planes add a prefix here instead of teaching every mount
 * filter about another hardcoded string.
 */
import { pluginApiBase } from './plugin-paths.ts';

export const PROTECTED_API_PREFIXES = [
  '/api/auth',
  '/api/plugins',
  '/api/adapters',
  '/api/coordination',
] as const;

function matchesPrefix(prefix: string, path: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * True when `path` belongs to a protected control plane. A plugin's own
 * `/api/plugins/<id>` namespace is carved out so it can mount its routes there.
 */
export function isProtectedApiPath(path: string, pluginId = ''): boolean {
  if (pluginId !== '') {
    const own = pluginApiBase(pluginId);
    if (path === own || path.startsWith(`${own}/`)) return false;
  }
  return PROTECTED_API_PREFIXES.some((prefix) => matchesPrefix(prefix, path));
}

/** Alias without the `Api` qualifier for host call sites. */
export const isProtectedPath = isProtectedApiPath;

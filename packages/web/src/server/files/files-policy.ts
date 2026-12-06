/**
 * Path and request policy for the session-scoped Files server.
 */

import { isAbsolute, resolve } from 'node:path';

export type RelPathResult = { ok: true; rel: string } | { ok: false; error: string };

/**
 * Validate and normalise a root-relative request path. Rejects absolute paths,
 * drive letters, UNC shares, traversal, NULs and `%`.
 */
export function sanitizeRelPath(raw: string): RelPathResult {
  if (raw.includes('\0')) return { ok: false, error: 'path contains a null byte' };
  if (raw.includes('%')) return { ok: false, error: 'path contains a percent character' };
  if (raw === '') return { ok: true, rel: '' };
  if (isAbsolute(raw) || raw.startsWith('/') || raw.startsWith('\\') || /^[A-Za-z]:/.test(raw)) {
    return { ok: false, error: 'absolute paths are not allowed' };
  }
  const segs = raw.split(/[\\/]+/);
  const kept: string[] = [];
  for (const segment of segs) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return { ok: false, error: 'path traversal is not allowed' };
    kept.push(segment);
  }
  return { ok: true, rel: kept.join('/') };
}

/** Resolve a validated relative path into a canonical absolute path under `root`. */
export function resolveWithinRoot(root: string, rel: string): string | null {
  const joined = resolve(root, rel === '' ? '.' : rel);
  if (joined !== root && !(root.endsWith('/') ? joined.startsWith(root) : joined.startsWith(`${root}/`))) {
    return null;
  }
  return joined;
}

/** Conservative cap on streamed downloads (200 MiB). */
export const DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024;

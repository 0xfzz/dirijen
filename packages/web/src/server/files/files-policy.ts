/**
 * Path and request policy for the session-scoped Files server.
 */

import { isAbsolute, relative, resolve, sep } from 'node:path';

export type RelPathResult = { ok: true; rel: string } | { ok: false; error: string };

/**
 * Platform path primitives used for containment checks. Production defaults to
 * the host platform (`node:path`); tests can inject `path.win32` / `path.posix`
 * to exercise both separator shapes on any host.
 */
export interface PathApi {
  readonly sep: string;
  isAbsolute(path: string): boolean;
  relative(from: string, to: string): string;
  resolve(...paths: string[]): string;
}

const platformPath: PathApi = { sep, isAbsolute, relative, resolve };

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

function relativeInsideRoot(root: string, candidate: string, pathApi: PathApi): boolean {
  const rel = pathApi.relative(root, candidate);
  if (rel === '') return true;
  if (pathApi.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${pathApi.sep}`);
}

/** Resolve a validated relative path into a canonical absolute path under `root`. */
export function resolveWithinRoot(root: string, rel: string, pathApi: PathApi = platformPath): string | null {
  const normalizedRoot = pathApi.resolve(root);
  const joined = pathApi.resolve(normalizedRoot, rel === '' ? '.' : rel);
  return relativeInsideRoot(normalizedRoot, joined, pathApi) ? joined : null;
}

/** Check whether `candidateReal` is equal to or strictly inside `rootReal`. */
export function isPathInside(
  rootReal: string,
  candidateReal: string,
  pathApi: PathApi = platformPath,
): boolean {
  return relativeInsideRoot(rootReal, candidateReal, pathApi);
}

/**
 * Resolve `candidate` and return it only when it is inside one of the explicit
 * `roots`. Sibling prefixes, traversal, and cross-drive paths are rejected.
 */
export function resolveWithinAnyRoot(
  roots: readonly string[],
  candidate: string,
  pathApi: PathApi = platformPath,
): string | null {
  const resolvedCandidate = pathApi.resolve(candidate);
  for (const root of roots) {
    const resolvedRoot = pathApi.resolve(root);
    if (relativeInsideRoot(resolvedRoot, resolvedCandidate, pathApi)) return resolvedCandidate;
  }
  return null;
}

/**
 * Validate a relative `/` subpath against traversal, backslashes, NUL bytes,
 * and optional forbidden segments (e.g. `.git`). Returns normalized segments, or
 * `null` when malformed.
 */
export function splitSafeSubpath(
  rel: string,
  options?: { readonly allowEmpty?: boolean; readonly forbidSegments?: ReadonlySet<string> },
): string[] | null {
  if (rel.includes('\0') || rel.includes('\\')) return null;
  if (rel === '') return (options?.allowEmpty ?? true) ? [] : null;
  if (rel.startsWith('/') || rel.endsWith('/')) return null;

  const segments = rel.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return null;
    if (options?.forbidSegments?.has(seg)) return null;
  }
  return segments;
}

/** Conservative cap on streamed downloads (200 MiB). */
export const DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024;

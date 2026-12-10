/**
 * Shared contained JS/TS module loader for dynamic BYO harnesses and plugins.
 * Resolves symlinks via `realpathSync` against the package root and appends a
 * `?rev=<mtimeMs>` cache buster so hot-reloading edited files re-evaluates them.
 */

import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPathInside } from '../files/fs-safety.ts';

/** Resolve a manifest-declared entry to a real path inside `root`. */
export function resolveContainedEntry(root: string, entry: string): string | null {
  let rootReal: string;
  try {
    rootReal = realpathSync(resolve(root));
  } catch {
    return null;
  }
  const candidate = resolve(rootReal, entry);
  if (!isPathInside(rootReal, candidate)) return null;
  let candidateReal: string;
  try {
    candidateReal = realpathSync(candidate);
  } catch {
    return null;
  }
  return isPathInside(rootReal, candidateReal) ? candidateReal : null;
}

/** Import a contained module with `?rev=<mtime>` cache busting. */
export async function importContainedModule<T = Record<string, unknown>>(entryPath: string): Promise<T> {
  let rev = '';
  try {
    const info = statSync(entryPath, { bigint: true });
    rev = `?rev=${info.mtimeNs}-${info.size}`;
  } catch {
    rev = '';
  }
  // Bun strips `?rev=` from `file://` URLs; raw paths preserve the query cache key under Bun
  // while Node ESM requires a `file://` URL.
  const base = 'Bun' in globalThis ? entryPath : pathToFileURL(entryPath).href;
  return (await import(`${base}${rev}`)) as T;
}
